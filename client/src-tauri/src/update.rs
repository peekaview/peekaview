//! New versions of the desktop app: published builds ask GitHub once a day whether there is a
//! newer one (`latest.json` in the release "desktop-latest"). The PeekaView window offers it; a
//! click downloads it, checks its signature (public key in tauri.conf.json), installs it and
//! restarts PeekaView.

use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::UpdaterExt;

const HOUR: Duration = Duration::from_secs(3600);

static AVAILABLE: AtomicBool = AtomicBool::new(false);

pub fn start(app: &AppHandle) {
    // Builds from master carry their number (2.0.123). Local and pull request builds stay at
    // 2.0.0: they are signed differently and must not replace themselves with the published app.
    if app.package_info().version.patch == 0 {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let pause = match newer(&app).await {
                Ok(true) => {
                    AVAILABLE.store(true, Ordering::SeqCst);
                    let _ = app.emit_to("main", "update", ());
                    return;
                }
                Ok(false) => 24 * HOUR,
                Err(e) => {
                    crate::log(&format!("update check: {e}"));
                    HOUR
                }
            };
            tokio::time::sleep(pause).await;
        }
    });
}

async fn newer(app: &AppHandle) -> tauri_plugin_updater::Result<bool> {
    Ok(app.updater()?.check().await?.is_some())
}

#[tauri::command]
pub fn update_available() -> bool {
    AVAILABLE.load(Ordering::SeqCst)
}

#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    install(app).await.map_err(|e| {
        crate::log(&format!("update: {e}"));
        "Das Update konnte nicht installiert werden. Versuche es später noch einmal oder lade die neue Version von peekaview.de/download.".into()
    })
}

async fn install(app: AppHandle) -> tauri_plugin_updater::Result<()> {
    // ends the process without RunEvent::Exit: a share is saved for the next start
    let handle = app.clone();
    let before_exit = move || {
        crate::session::shutdown(&handle, false);
        handle.cleanup_before_exit();
    };
    // Windows: the installer needs this process gone, the plugin ends it
    #[allow(unused_mut)]
    let mut updater = app.updater_builder().on_before_exit(before_exit.clone());
    #[cfg(target_os = "macos")]
    let translocated = translocated();
    #[cfg(target_os = "macos")]
    if let Some(bundle) = &translocated {
        updater = updater.executable_path(bundle.join("Contents/MacOS/peekaview"));
    }
    // asked again: every build replaces the files under the same names, so what was found
    // earlier may no longer match its signature
    let Some(update) = updater.build()?.check().await? else { return Ok(()) };
    update.download_and_install(|_, _| {}, || {}).await?;
    // the path this process was started from went with the old version; on the main thread, as
    // macOS lets only that one remove the tray icon
    #[cfg(target_os = "macos")]
    if let Some(bundle) = translocated {
        let _ = app.run_on_main_thread(move || {
            before_exit();
            if let Err(e) = std::process::Command::new("/usr/bin/open").arg("-n").arg(bundle).spawn() {
                crate::log(&format!("update: restart: {e}"));
            }
            std::process::exit(0);
        });
        return Ok(());
    }
    crate::restart_app(app);
    Ok(())
}

/// Where the app really lies, if macOS runs it from a read-only mount ("App Translocation"). It
/// does so with an app that was downloaded and started without having been moved first.
#[cfg(target_os = "macos")]
fn translocated() -> Option<std::path::PathBuf> {
    use std::{ffi, os::unix::ffi::OsStrExt};
    let exe = std::env::current_exe().ok()?;
    if !exe.components().any(|c| c.as_os_str() == "AppTranslocation") {
        return None;
    }
    let path = ffi::CString::new(exe.as_os_str().as_bytes()).ok()?;
    let mut fs: libc::statfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statfs(path.as_ptr(), &mut fs) } != 0 {
        return None;
    }
    let source = unsafe { ffi::CStr::from_ptr(fs.f_mntfromname.as_ptr()) };
    Some(ffi::OsStr::from_bytes(source.to_bytes()).into())
}
