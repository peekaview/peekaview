//! Access without sign-in. macOS: see `mac` (LaunchDaemon + LaunchAgent for the login window and
//! the user sessions; the agent is the helper). Windows: a service (LocalSystem) keeps a helper
//! running in the active console session. The helper is this same program started with `--helper`: it waits in the
//! permanent links marked "Auch ohne Anmeldung", captures the whole desktop with DXGI Desktop
//! Duplication and injects input as SYSTEM, so the sign-in screen, the lock screen and UAC prompts
//! can be used from afar. Strg+Alt+Entf goes through the service (SendSAS).
//!
//! Roles of the executable, picked from the command line before Tauri starts:
//! * (none) – the normal app of the signed-in user
//! * `--service` – run by the service control manager
//! * `--helper` – started by the service in the console session
//! * `--install-service <app data dir>` / `--uninstall-service` – the elevated (UAC) setup step

pub mod desk;
pub mod helper;
pub mod log;
pub mod mac;
pub mod protocol;
pub mod special;
pub mod store;

#[cfg(target_os = "windows")]
pub mod client;
#[cfg(target_os = "windows")]
pub mod indicator;
#[cfg(target_os = "windows")]
pub mod install;
#[cfg(target_os = "windows")]
pub mod service;

use std::{path::PathBuf, sync::OnceLock};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

/// Windows or macOS: the platforms with a service.
pub const AVAILABLE: bool = cfg!(any(target_os = "windows", target_os = "macos"));
const UNAVAILABLE: &str = "Zugriff ohne Anmeldung gibt es nur unter Windows und macOS.";

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub const SERVICE_NAME: &str = "PeekaViewService";
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub const SERVICE_DISPLAY: &str = "PeekaView Fernzugriff";
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub const PIPE: &str = r"\\.\pipe\peekaview-service";
/// Which build this is: every build of the app offers to update a service from another one. (The
/// version number alone stays the same from build to build.)
pub const VERSION: &str = match option_env!("GITHUB_SHA") {
    Some(commit) => commit,
    None => env!("CARGO_PKG_VERSION"),
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Role {
    App,
    Service,
    Helper,
    Install(PathBuf),
    Uninstall,
}

/// The role from the command line (`args` without the program name). Only exact flags count –
/// a deep link or file argument never switches the role.
pub fn role_from_args(args: &[String]) -> Role {
    match args {
        [flag] if flag == "--service" => Role::Service,
        [flag] if flag == "--helper" => Role::Helper,
        [flag] if flag == "--uninstall-service" => Role::Uninstall,
        [flag, dir] if flag == "--install-service" && !dir.is_empty() => Role::Install(PathBuf::from(dir)),
        _ => Role::App,
    }
}

static ROLE: OnceLock<Role> = OnceLock::new();

pub fn set_role(role: Role) {
    let _ = ROLE.set(role);
}

fn role() -> &'static Role {
    ROLE.get().unwrap_or(&Role::App)
}

/// Running as the SYSTEM helper in the console session.
pub fn helper() -> bool {
    *role() == Role::Helper
}

/// A role that writes to `%ProgramData%\PeekaView`.
pub fn privileged() -> bool {
    !matches!(role(), Role::App)
}

/// `%ProgramData%\PeekaView` – only SYSTEM and administrators may write there.
pub fn data_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    return PathBuf::from(std::env::var("ProgramData").unwrap_or_else(|_| r"C:\ProgramData".into())).join("PeekaView");
    #[cfg(target_os = "macos")]
    return PathBuf::from(mac::SUPPORT);
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    std::env::temp_dir().join("peekaview-unattended")
}

/// Runs a non-app role to its end; returns the process exit code. `None` for the app.
pub fn run_role(role: &Role) -> Option<i32> {
    #[cfg(target_os = "windows")]
    {
        let result = match role {
            Role::Service => service::run(),
            Role::Install(dir) => install::install(dir),
            Role::Uninstall => install::uninstall(),
            Role::App | Role::Helper => return None,
        };
        Some(match result {
            Ok(()) => 0,
            Err(e) => {
                crate::log(&format!("{role:?}: {e}"));
                1
            }
        })
    }
    #[cfg(target_os = "macos")]
    {
        let result = match role {
            Role::Service => mac::service::run(),
            Role::Install(dir) => mac::install::install(dir),
            Role::Uninstall => mac::install::uninstall(),
            Role::App | Role::Helper => return None,
        };
        Some(match result {
            Ok(()) => 0,
            Err(e) => {
                crate::log(&format!("{role:?}: {e}"));
                eprintln!("PeekaView: {e}");
                1
            }
        })
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        match role {
            Role::App | Role::Helper => None,
            _ => Some(2),
        }
    }
}

// ------------------------------------------------------------------ wrong PINs

/// The service counts wrong PINs in a file of its own, next to the links, tells the app which links
/// are locked and unlocks them again. The Windows helper counts in the same file; the macOS agent
/// may not write there and asks the daemon (see `pin_guard`).
#[cfg_attr(not(any(target_os = "windows", target_os = "macos")), allow(dead_code))]
pub fn init_pin_guard() {
    crate::pin_guard::init(&data_dir().join("pin_guard.json"), |id| log::event(&link_name(id), "–", "Link nach zu vielen falschen PINs gesperrt"));
}

#[cfg_attr(not(any(target_os = "windows", target_os = "macos")), allow(dead_code))]
fn link_name(id: &str) -> String {
    store::get().rooms.iter().find(|r| r.id == id).map(|r| r.name.clone()).unwrap_or_default()
}

/// The links of the service (ids) that are locked.
#[cfg_attr(not(any(target_os = "windows", target_os = "macos")), allow(dead_code))]
fn locked_links() -> Vec<String> {
    store::get().rooms.into_iter().map(|r| r.id).filter(|id| crate::pin_guard::locked(id)).collect()
}

#[cfg_attr(not(any(target_os = "windows", target_os = "macos")), allow(dead_code))]
fn unlock_link(id: &str) {
    crate::pin_guard::reset(id);
    log::event(&link_name(id), "–", "Link entsperrt");
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
/// Pause before the service starts its helper again after `failures` failed starts or crashes.
pub fn backoff(failures: u32) -> std::time::Duration {
    std::time::Duration::from_secs(if failures == 0 { 0 } else { (1u64 << failures.min(6)).min(60) })
}

// ------------------------------------------------------------------ the user's app

/// State of the service for the link settings.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Status {
    pub installed: bool,
    pub running: bool,
    pub version: Option<String>,
    /// links (ids) locked after too many wrong PINs
    pub locked: Vec<String>,
}

pub fn status() -> Status {
    #[cfg(target_os = "windows")]
    return client::status();
    #[cfg(target_os = "macos")]
    return mac::client::status().0;
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    Status::default()
}

/// macOS: (FileVault on, authenticated restart possible) as the daemon sees it.
fn filevault() -> (bool, bool) {
    #[cfg(target_os = "macos")]
    {
        let (_, on, auth) = mac::client::status();
        (on, auth)
    }
    #[cfg(not(target_os = "macos"))]
    (false, false)
}

static SHARE_ERROR: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// The helper could not share the screen: why (for the viewers), or `None` when it worked.
pub fn set_share_error(error: Option<String>) {
    *SHARE_ERROR.lock().unwrap() = error;
}

pub fn share_error() -> Option<String> {
    SHARE_ERROR.lock().unwrap().clone()
}

/// The macOS agent may restart the Mac (through the daemon).
pub fn restart_available() -> bool {
    cfg!(target_os = "macos") && helper()
}

/// macOS agent: is FileVault on (a restart then stops at the unlock unless authenticated)?
/// Asked of the daemon at most once a minute (the share's state is sent often).
pub fn restart_filevault() -> bool {
    if !restart_available() {
        return false;
    }
    static CACHE: std::sync::Mutex<Option<(std::time::Instant, bool)>> = std::sync::Mutex::new(None);
    let mut cache = CACHE.lock().unwrap();
    if let Some((at, on)) = *cache {
        if at.elapsed() < std::time::Duration::from_secs(60) {
            return on;
        }
    }
    let on = filevault().0;
    *cache = Some((std::time::Instant::now(), on));
    on
}

/// The macOS agent asks the daemon to restart the Mac (`user`/`password`: authenticated restart
/// with FileVault). Blocking.
pub fn restart(user: Option<String>, password: Option<String>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if !helper() {
            return Err("Neustart geht nur über den PeekaView-Dienst („Auch ohne Anmeldung“ beim festen Link).".into());
        }
        mac::client::restart(user, password)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (user, password);
        Err("Neustart aus der Ferne gibt es bisher nur auf dem Mac.".into())
    }
}

/// One request to the service.
#[allow(unused_variables)]
fn ask(request: &protocol::Request) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    return client::ask(request);
    #[cfg(target_os = "macos")]
    return mac::client::ask(request);
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    Err(UNAVAILABLE.into())
}

/// The links (ids) the service has locked after too many wrong PINs.
pub fn locked(rooms: &[crate::rooms::Room]) -> Vec<String> {
    if rooms.iter().any(|r| r.unattended) {
        status().locked
    } else {
        vec![]
    }
}

/// Unlocks a link in the service, if it is locked there.
pub fn unlock(room: &crate::rooms::Room) -> Result<(), String> {
    if locked(std::slice::from_ref(room)).contains(&room.id) {
        ask(&protocol::Request::Unlock { room: room.id.clone() })
    } else {
        Ok(())
    }
}

/// Does the running service take care of the link (then the app does not wait in it as well)?
pub fn served_by_service(room: &crate::rooms::Room) -> bool {
    room.unattended && AVAILABLE && !helper() && status().running
}

#[tauri::command]
pub async fn unattended_status() -> Value {
    let (s, (filevault, authrestart)) = tauri::async_runtime::spawn_blocking(|| (status(), filevault())).await.unwrap_or_default();
    json!({
        "available": AVAILABLE,
        "os": if cfg!(target_os = "macos") { "macos" } else { "windows" },
        "filevault": filevault,
        "authrestart": authrestart,
        "installed": s.installed,
        "running": s.running,
        "version": s.version,
        "outdated": s.version.as_deref().is_some_and(|v| v != VERSION),
    })
}

/// Switches "Auch ohne Anmeldung" for a link: the flag goes into rooms.json, then the elevated
/// setup step (UAC) hands the links over to the service – or removes it when none is left.
#[tauri::command]
pub async fn unattended_set(app: AppHandle, id: String, on: bool) -> Result<(), String> {
    if !AVAILABLE {
        return Err(UNAVAILABLE.into());
    }
    let room = crate::rooms::get(&app, &id).ok_or("Link nicht gefunden.")?;
    if on && (!room.remote || room.pin.is_none()) {
        return Err("Braucht Fernzugriff und eine PIN.".into());
    }
    let before = room.unattended;
    crate::rooms::set_unattended(&app, &id, on)?;
    let any = crate::rooms::all(&app).iter().any(|r| r.unattended && r.remote && r.pin.is_some());
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || setup(any, &dir)).await.map_err(|e| e.to_string())?;
    if let Err(e) = result {
        let _ = crate::rooms::set_unattended(&app, &id, before);
        return Err(e);
    }
    crate::rooms_changed(&app);
    Ok(())
}

/// After a link changed in the app (PIN, renewed, deleted, remote access off): the service must
/// not keep serving the old one. It gives it up right away, which needs no administrator; handing
/// over the new version, or removing a service without links, does (UAC prompt). If that is
/// declined, the link is reachable only while signed in, and says so.
pub fn links_changed(app: &AppHandle, before: &[crate::rooms::Room]) {
    if !AVAILABLE || helper() {
        return;
    }
    let after = crate::rooms::all(app);
    let Changes { gone, new } = changes(before, &after);
    if gone.is_empty() && new.is_empty() {
        return;
    }
    let any = !store::sanitize("", &[], after).rooms.is_empty();
    let Ok(dir) = app.path().app_data_dir() else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        if !status().installed {
            return;
        }
        let withdrawn = gone.is_empty() || ask(&protocol::Request::Withdraw { rooms: gone }).inspect_err(|e| crate::log(&format!("unattended: links not withdrawn – {e}"))).is_ok();
        if withdrawn && new.is_empty() && any {
            return;
        }
        let Err(e) = setup(any, &dir) else { return };
        crate::log(&format!("unattended: links not handed over – {e}"));
        if !withdrawn {
            notify(&app, "PeekaView: Alter Link noch gültig", "Der Dienst hat die Änderung nicht bekommen und hält den bisherigen Link weiter bereit. Schalte unter Feste Links „Auch ohne Anmeldung“ einmal um und bestätige die Abfrage.");
        } else if !new.is_empty() {
            for id in &new {
                let _ = crate::rooms::set_unattended(&app, id, false);
            }
            crate::rooms_changed(&app);
            notify(&app, "PeekaView: Zugriff ohne Anmeldung ist aus", "Der geänderte Link ist nur erreichbar, solange du angemeldet bist. Unter Feste Links kannst du „Auch ohne Anmeldung“ wieder einschalten.");
        }
    });
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(title).body(body).show();
}

/// What a change in the app means for the service.
#[derive(Debug, PartialEq)]
struct Changes {
    /// links (ids) it holds in a version that is no longer right
    gone: Vec<String>,
    /// links (ids) it has to be given
    new: Vec<String>,
}

/// Compares what decides who gets in: the link, its key and its PIN. (A new name alone is no
/// reason to ask for an administrator.)
fn changes(before: &[crate::rooms::Room], after: &[crate::rooms::Room]) -> Changes {
    let served = |rooms: &[crate::rooms::Room]| -> Vec<(String, String)> {
        let access = |r: &crate::rooms::Room| json!([r.secret, r.key, r.pin]).to_string();
        store::sanitize("", &[], rooms.to_vec()).rooms.iter().map(|r| (r.id.clone(), access(r))).collect()
    };
    let (before, after) = (served(before), served(after));
    let missing = |a: &[(String, String)], b: &[(String, String)]| a.iter().filter(|r| !b.contains(r)).map(|r| r.0.clone()).collect();
    Changes { gone: missing(&before, &after), new: missing(&after, &before) }
}

/// The elevated step: install / update the service with the links, or remove it.
#[allow(unused_variables)]
fn setup(any: bool, dir: &std::path::Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let args = if any { vec!["--install-service".to_string(), dir.display().to_string()] } else { vec!["--uninstall-service".to_string()] };
        if !any && !status().installed {
            return Ok(());
        }
        client::elevate(&args)
    }
    #[cfg(target_os = "macos")]
    {
        let args = if any { vec!["--install-service".to_string(), dir.display().to_string()] } else { vec!["--uninstall-service".to_string()] };
        if !any && !status().installed {
            return Ok(());
        }
        mac::client::elevate(&args)
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    Err(UNAVAILABLE.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn roles_need_exact_flags() {
        assert_eq!(role_from_args(&args(&[])), Role::App);
        assert_eq!(role_from_args(&args(&["--service"])), Role::Service);
        assert_eq!(role_from_args(&args(&["--helper"])), Role::Helper);
        assert_eq!(role_from_args(&args(&["--uninstall-service"])), Role::Uninstall);
        assert_eq!(role_from_args(&args(&["--install-service", r"C:\x"])), Role::Install(PathBuf::from(r"C:\x")));
        assert_eq!(role_from_args(&args(&["--install-service"])), Role::App);
        assert_eq!(role_from_args(&args(&["peekaview://share?room=--helper"])), Role::App, "deep links never pick a role");
        assert_eq!(role_from_args(&args(&["--helper", "--service"])), Role::App);
    }

    fn room(unattended: bool, secret: &str) -> crate::rooms::Room {
        crate::rooms::Room {
            id: "r".into(),
            name: "Büro".into(),
            secret: secret.into(),
            key: "11".repeat(32),
            pin: Some(crate::rooms::Pin { salt: "c2FsdA==".into(), key: "a2V5".into() }),
            remote: true,
            unattended,
            apps: vec![],
            desktop: false,
            screens: vec![],
        }
    }

    #[test]
    fn the_service_gives_up_what_changed() {
        let ids = |ids: &[&str]| ids.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let old = room(true, "AbCdEfGhIjKlMnOpQrStUv");
        let change = |after: &[crate::rooms::Room]| changes(std::slice::from_ref(&old), after);
        // renewed, another PIN: the old version goes, the new one has to be handed over
        assert_eq!(change(&[room(true, "ZZCdEfGhIjKlMnOpQrStUv")]), Changes { gone: ids(&["r"]), new: ids(&["r"]) });
        let mut pin = old.clone();
        pin.pin.as_mut().unwrap().key = "bmV1".into();
        assert_eq!(change(&[pin]), Changes { gone: ids(&["r"]), new: ids(&["r"]) });
        // deleted, remote access off: nothing new, so nobody is asked for an administrator
        assert_eq!(change(&[]), Changes { gone: ids(&["r"]), new: vec![] });
        let mut off = old.clone();
        off.remote = false;
        assert_eq!(change(&[off]), Changes { gone: ids(&["r"]), new: vec![] });
    }

    #[test]
    fn other_changes_do_not_concern_the_service() {
        let none = Changes { gone: vec![], new: vec![] };
        let old = room(true, "AbCdEfGhIjKlMnOpQrStUv");
        let mut renamed = old.clone();
        renamed.name = "Werkstatt".into();
        assert_eq!(changes(std::slice::from_ref(&old), &[renamed]), none);
        assert_eq!(changes(&[room(false, "AbCdEfGhIjKlMnOpQrStUv")], &[room(false, "ZZCdEfGhIjKlMnOpQrStUv")]), none, "not served at all");
    }

    #[test]
    fn helper_restarts_slow_down() {
        let secs: Vec<u64> = (0..9).map(|f| backoff(f).as_secs()).collect();
        assert_eq!(secs, vec![0, 2, 4, 8, 16, 32, 60, 60, 60]);
    }
}
