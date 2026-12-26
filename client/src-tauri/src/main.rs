#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod capture;
mod clip;
mod control;
mod guard;
mod focus;
mod fixed_rooms;
mod invite;
mod local_network;
mod lock;
mod p2p;
mod pin_guard;
#[cfg(target_os = "macos")]
mod macos;
mod permissions;
mod recording;
mod resume;
mod rooms;
#[cfg(target_os = "macos")]
mod speech;
mod input;
mod session;
mod settings;
mod sources;
mod tray;
mod unattended;
mod transcripts;
mod update;
mod video;
mod viewers;

use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;

pub const OVERLAY_TITLE: &str = "PeekaView Overlay";

/// Appends a line to the diagnostic log (<tmp>/peekaview.log).
pub fn log(line: &str) {
    use std::io::Write;
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    // root (the Mac service's daemon, its agent at the login window, the setup step) must not
    // create a root-owned file in a user's temp folder
    #[cfg(target_os = "macos")]
    let path = if unsafe { libc::geteuid() } == 0 { std::path::PathBuf::from("/Library/Logs/PeekaView.log") } else { std::env::temp_dir().join("peekaview.log") };
    #[cfg(not(target_os = "macos"))]
    let path = std::env::temp_dir().join("peekaview.log");
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{stamp} {line}");
    }
}

#[tauri::command]
async fn list_sources() -> Vec<sources::SourceInfo> {
    sources::list()
}

/// Red frames around the sources picked in the UI (before sharing starts); empty hides them.
#[tauri::command]
async fn highlight(app: AppHandle, sources: Vec<String>) {
    session::highlight(&app, &sources);
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn start_share(
    app: AppHandle,
    site: String,
    name: String,
    sources: Vec<String>,
    room: Option<String>,
    color: Option<String>,
    relays: Option<Vec<String>>,
    ice: Option<serde_json::Value>,
    turn_urls: Option<Vec<String>>,
    turn_secret: Option<String>,
    signing_key: Option<String>,
    fixed_call: Option<String>,
    // a share continued from the browser (peekaview://continue): what viewers may (only "view"
    // or "draw" – remote control is switched on here)
    mode: Option<String>,
) -> Result<serde_json::Value, String> {
    let room = room.filter(|r| !r.trim().is_empty());
    let mode = mode.as_deref().and_then(session::Mode::parse).filter(|m| *m != session::Mode::Control);
    let clean = |l: Option<Vec<String>>| l.unwrap_or_default().into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    let opts = session::StartOptions {
        site,
        name,
        sources,
        room,
        color,
        relays: clean(relays),
        ice,
        turn_urls: clean(turn_urls),
        turn_secret: turn_secret.filter(|s| !s.is_empty()),
        signing_key: signing_key.filter(|k| !k.is_empty()),
        admitted: vec![],
        remote: None,
        fixed_call,
    };
    let mut hosted = session::start(app.clone(), opts).await.inspect_err(|e| log(&format!("start_share: {e}")))?;
    if let Some(mode) = mode {
        session::set_mode(&app, mode);
        hosted["mode"] = serde_json::json!(mode.as_str());
    }
    // the link is ready to paste right away (the toolbar says so)
    if let Some(link) = hosted["link"].as_str() {
        if clip::os::write(Some(link.to_string()), None, None, &[]).is_ok() {
            session::link_copied();
        }
    }
    Ok(hosted)
}

/// Errors of the app's own pages, into the log.
#[tauri::command]
fn log_js(message: String) {
    log(&format!("js: {}", message.chars().take(500).collect::<String>()));
}

/// Hides the PeekaView window (it stays in the tray).
#[tauri::command]
fn hide_window(app: AppHandle) {
    hide_main(&app);
}

/// A short message in the toolbar while sharing, otherwise in the PeekaView window.
#[tauri::command]
fn toast(app: AppHandle, text: String) {
    let to = if app.get_webview_window("toolbar").is_some() { "toolbar" } else { "main" };
    let _ = app.emit_to(to, "toast", text);
}

fn hide_main(app: &AppHandle) {
    MAIN_REQUESTED.store(false, std::sync::atomic::Ordering::SeqCst);
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
    sync_dock(app);
}

#[tauri::command]
fn permission_status() -> permissions::Status {
    permissions::status()
}

/// `kind`: "screen" or "accessibility"
#[tauri::command]
async fn request_permission(app: AppHandle, kind: String) {
    permissions::request(&app, &kind);
}

#[tauri::command]
async fn drag_app(app: AppHandle, kind: String) -> Result<(), String> {
    permissions::drag_app(&app, &kind)
}

#[tauri::command]
async fn open_permission_settings(kind: String) -> Result<(), String> {
    permissions::open_settings(&kind)
}

/// Whether PeekaView may reach devices in the local network (macOS asks the user once).
#[tauri::command]
async fn local_network_status(app: AppHandle) -> bool {
    local_network::allowed(&app)
}

#[tauri::command]
async fn open_local_network_settings() -> Result<(), String> {
    local_network::open_settings()
}

/// Shows the PeekaView window (share picker / running share) in front.
static MAIN_READY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static MAIN_REQUESTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn show_main(app: &AppHandle) {
    if unattended::helper() {
        return;
    }
    MAIN_REQUESTED.store(true, std::sync::atomic::Ordering::SeqCst);
    if !permissions::ready() {
        permissions::request(app, "screen");
        return;
    }
    if !MAIN_READY.load(std::sync::atomic::Ordering::SeqCst) {
        let _ = app.emit_to("main", "initialize", ());
        return;
    }
    if let Some(main) = app.get_webview_window("main") {
        set_dock(app, true);
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
}

#[tauri::command]
fn main_requested() -> bool {
    MAIN_REQUESTED.load(std::sync::atomic::Ordering::SeqCst)
}

/// Show only after permission checks and restoration have finished in the hidden webview.
#[tauri::command]
fn main_ready(app: AppHandle) {
    if !permissions::ready_for_request() { return; }
    MAIN_READY.store(true, std::sync::atomic::Ordering::SeqCst);
    if MAIN_REQUESTED.load(std::sync::atomic::Ordering::SeqCst) { show_main(&app); }
    resume::finish_permissions(&app);
}

/// Windows that bring the Dock icon along (macOS). The toolbar and the frames do not: a running
/// share without any of these lives in the tray only.
fn in_dock(label: &str) -> bool {
    matches!(label, "main" | "rooms" | "permission" | "clipboard" | "transcripts" | "fixed-rooms") || label.starts_with("viewer-") || label.starts_with("transcript-") || label.starts_with("fixed-call-")
}

/// Dock icon (and ⌘-Tab) only while one of PeekaView's windows is open – once they are closed or
/// hidden, PeekaView sits in the tray alone.
pub fn sync_dock(app: &AppHandle) {
    let app = app.clone();
    // after the window event: a window being hidden still counts as visible while it is reported
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(150));
        let open = app.webview_windows().iter().any(|(label, w)| in_dock(label) && w.is_visible().unwrap_or(false));
        set_dock(&app, open);
    });
}

#[allow(unused_variables)]
pub fn set_dock(app: &AppHandle, visible: bool) {
    #[cfg(target_os = "macos")]
    {
        use std::sync::atomic::{AtomicU8, Ordering};
        // 0 = not set yet, 1 = in the Dock, 2 = tray only
        static STATE: AtomicU8 = AtomicU8::new(0);
        let want = if visible { 1 } else { 2 };
        if STATE.swap(want, Ordering::SeqCst) == want {
            return;
        }
        let policy = if visible { tauri::ActivationPolicy::Regular } else { tauri::ActivationPolicy::Accessory };
        let _ = app.set_activation_policy(policy);
    }
}

/// Where the toolbar sits. Until the user drags it, it is centered at the top edge; afterwards the
/// bar's left edge stays where it was put (physical pixels), also while the panel folds out.
struct Toolbar {
    /// left edge of the bar and top edge, set by dragging
    anchor: Option<(i32, i32)>,
    /// offset of the bar inside the window (logical px): the panel below may be wider
    bar_left: f64,
    /// the grip was grabbed: moves come from the user until the next resize (our own resizes
    /// move the window too – Cocoa keeps the bottom-left corner)
    dragging: bool,
    /// folded at the screen's right edge
    collapsed: bool,
    /// right edge of the bar inside the window (logical px)
    bar_right: f64,
    /// folded: the top edge the user moved it to along the screen's edge (physical px), and the
    /// window's top edge when that move started
    dock_y: Option<i32>,
    dock_start: Option<i32>,
}

static TOOLBAR: std::sync::Mutex<Toolbar> =
    std::sync::Mutex::new(Toolbar { anchor: None, bar_left: 0.0, dragging: false, collapsed: false, bar_right: 0.0, dock_y: None, dock_start: None });

/// The toolbar of a running share reports the size it needs (bar only, or bar + join requests),
/// where the bar starts inside it and the parts that show something (`parts`: [x, y, w, h] in CSS
/// px – the rest is transparent margin for the shadow). Folded (`collapsed`), only the owl and the
/// grip stick out of the screen's right edge.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn toolbar_resize(window: tauri::WebviewWindow, width: f64, height: f64, bar_left: Option<f64>, bar_right: Option<f64>, parts: Option<Vec<[f64; 4]>>, collapsed: Option<bool>) -> Result<(), String> {
    if let Some(parts) = parts {
        // input space: macOS points (= CSS px), elsewhere physical pixels
        #[cfg(target_os = "macos")]
        let k = 1.0;
        #[cfg(not(target_os = "macos"))]
        let k = window.scale_factor().unwrap_or(1.0);
        let parts = parts
            .iter()
            .filter(|p| p.iter().all(|v| v.is_finite()))
            .map(|[x, y, w, h]| guard::Rect { x: (x * k).floor() as i32, y: (y * k).floor() as i32, w: (w * k).ceil() as i32, h: (h * k).ceil() as i32 })
            .collect();
        guard::TOOLBAR.lock().unwrap().1 = Some(parts);
    }
    let collapsed = collapsed.unwrap_or(false);
    let mut toolbar = TOOLBAR.lock().unwrap();
    toolbar.dragging = false;
    toolbar.bar_left = bar_left.unwrap_or(0.0);
    toolbar.bar_right = bar_right.unwrap_or(width);
    toolbar.collapsed = collapsed;
    let monitors = window.available_monitors().unwrap_or_default();
    let monitor = toolbar
        .anchor
        .and_then(|(ax, ay)| {
            monitors.into_iter().find(|m| {
                let (p, s) = (m.position(), m.size());
                ax >= p.x && ay >= p.y && ax < p.x + s.width as i32 && ay < p.y + s.height as i32
            })
        })
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or("kein Bildschirm")?;
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let (w, h) = ((width * scale) as i32, (height * scale) as i32);
    let (ax, ay, aw, ah) = (area.position.x, area.position.y, area.size.width as i32, area.size.height as i32);
    let (x, y) = match toolbar.anchor {
        None => (ax + (aw - w) / 2, ay + (4.0 * scale) as i32),
        Some((left, top)) => (left - (toolbar.bar_left * scale) as i32, top),
    };
    // keep it on the screen (a panel folding out near the bottom pushes it up for a while);
    // folded, the bar sits right at the right edge – its shadow margin hangs over it – at the
    // height it was moved to there
    let (x, y) = if collapsed { (ax + aw - (toolbar.bar_right * scale) as i32, toolbar.dock_y.unwrap_or(y)) } else { (x.min(ax + aw - w).max(ax), y) };
    let y = y.min(ay + ah - h).max(ay);
    drop(toolbar);
    // size before position (Cocoa keeps the bottom-left corner when resizing)
    window.set_size(tauri::LogicalSize::new(width, height)).map_err(|e| e.to_string())?;
    window.set_position(tauri::PhysicalPosition::new(x, y)).map_err(|e| e.to_string())?;
    // `show` makes the toolbar key on macOS, undoing the initial focus of the shared window.
    #[cfg(target_os = "macos")]
    return window.with_webview(|view| unsafe { macos::show_without_focus(view.ns_window()) }).map_err(|e| e.to_string());
    // (elsewhere the same: a plain `show` would take the focus every time the bar changes size)
    #[cfg(not(target_os = "macos"))]
    {
        session::show_inactive(&window);
        Ok(())
    }
}

/// Folded at the screen's right edge, the grip moves the bar up and down: `dy` CSS px since the
/// grip was grabbed, `done` when it is let go.
#[tauri::command]
fn toolbar_dock_move(window: tauri::WebviewWindow, dy: f64, done: bool) -> Result<(), String> {
    let mut toolbar = TOOLBAR.lock().unwrap();
    if !toolbar.collapsed || !dy.is_finite() {
        return Ok(());
    }
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let start = *toolbar.dock_start.get_or_insert(pos.y);
    let scale = window.scale_factor().unwrap_or(1.0);
    let height = window.outer_size().map(|s| s.height as i32).unwrap_or(0);
    let monitor = window.current_monitor().ok().flatten().ok_or("kein Bildschirm")?;
    let area = monitor.work_area();
    let (ay, ah) = (area.position.y, area.size.height as i32);
    let y = (start + (dy * scale).round() as i32).min(ay + ah - height).max(ay);
    toolbar.dock_y = Some(y);
    if done {
        toolbar.dock_start = None;
    }
    drop(toolbar);
    window.set_position(tauri::PhysicalPosition::new(pos.x, y)).map_err(|e| e.to_string())
}

/// The toolbar of a running share: a small frameless bar at the top edge of the screen, always on
/// top. It shows itself once it knows its size (`toolbar_resize`) and goes when the share ends.
pub fn open_toolbar(app: &AppHandle) {
    if unattended::helper() {
        return;
    }
    if app.get_webview_window("toolbar").is_some() {
        return;
    }
    match tauri::WebviewWindowBuilder::new(app, "toolbar", tauri::WebviewUrl::App("desktop/toolbar.html".into()))
        .title("PeekaView")
        .inner_size(420.0, 64.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .theme(Some(tauri::Theme::Dark))
        .build()
    {
        // Unlike PeekaView's other windows, the toolbar is in the picture of a shared screen and
        // viewers may use it there (they see it marked as the presenter's). The input guard
        // knows it by its window id.
        Ok(window) => {
            *guard::TOOLBAR.lock().unwrap() = (None, None);
            #[cfg(target_os = "macos")]
            if let Ok(ns) = window.ns_window() {
                let ns = ns as usize;
                let _ = app.run_on_main_thread(move || {
                    let id = unsafe { macos::window_number(ns as *mut std::ffi::c_void) };
                    guard::TOOLBAR.lock().unwrap().0 = Some(id);
                });
            }
            #[cfg(target_os = "windows")]
            if let Ok(hwnd) = window.hwnd() {
                guard::TOOLBAR.lock().unwrap().0 = Some(hwnd.0 as usize as u32);
            }
            #[cfg(not(any(target_os = "macos", target_os = "windows")))]
            let _ = window;
        }
        Err(e) => log(&format!("toolbar: {e}")),
    }
}

/// The running share for the toolbar.
#[tauri::command]
fn live_info(app: AppHandle) -> Option<serde_json::Value> {
    session::live_info(&app)
}

/// The PeekaView window to pick what to share; `switching`: for the running share.
#[tauri::command]
fn show_picker(app: AppHandle, switching: bool) {
    show_main(&app);
    let _ = app.emit_to("main", "picker", switching);
}

/// Grip of a frameless panel (e.g. the clipboard): move its window with the mouse.
#[tauri::command]
fn drag_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

// ------------------------------------------------------------------ shared clipboard

// ------------------------------------------------------------------ settings & permanent rooms

/// The viewer site on Nostr: {url, state: idle|publishing|ok|error, error?, published?}.
/// Puts text on the system clipboard (the share link right after starting).
#[tauri::command]
fn copy_text(text: String) -> Result<(), String> {
    clip::os::write(Some(text), None, None, &[])
}

#[tauri::command]
fn get_settings(app: AppHandle) -> serde_json::Value {
    settings::get(&app)
}

/// Settings kept on the Rust side (shares, tray, rooms waiting for remote access).
#[tauri::command]
fn set_settings(app: AppHandle, patch: serde_json::Value) -> serde_json::Value {
    let settings = settings::set(&app, &patch);
    session::settings_changed(&app);
    tray::refresh(&app);
    // every window shows the same (PeekaView window, settings window)
    let _ = app.emit("settings", &settings);
    settings
}

#[tauri::command]
fn rooms_list(app: AppHandle) -> Vec<serde_json::Value> {
    let rooms = rooms::all(&app);
    let locked = unattended::locked(&rooms);
    rooms
        .iter()
        .map(|r| {
            let mut view = r.view();
            view["locked"] = (pin_guard::locked(&r.id) || locked.contains(&r.id)).into();
            view
        })
        .collect()
}

fn rooms_changed(app: &AppHandle) {
    p2p::lobby::sync(app, true);
    tray::refresh(app);
    let _ = app.emit("rooms", rooms_list(app.clone()));
}

#[tauri::command]
fn room_save(app: AppHandle, room: serde_json::Value) -> Result<serde_json::Value, String> {
    let before = rooms::all(&app);
    let saved = rooms::save(&app, &room)?;
    rooms_changed(&app);
    unattended::links_changed(&app, &before);
    Ok(saved.view())
}

#[tauri::command]
async fn room_pin(app: AppHandle, id: String, pin: Option<String>) -> Result<(), String> {
    let before = rooms::all(&app);
    // PBKDF2 takes a moment
    let a = app.clone();
    tauri::async_runtime::spawn_blocking(move || rooms::set_pin(&a, &id, pin.as_deref())).await.map_err(|e| e.to_string())??;
    rooms_changed(&app);
    unattended::links_changed(&app, &before);
    Ok(())
}

#[tauri::command]
fn room_renew(app: AppHandle, id: String) -> Result<(), String> {
    let before = rooms::all(&app);
    rooms::renew(&app, &id)?;
    rooms_changed(&app);
    unattended::links_changed(&app, &before);
    Ok(())
}

/// Unlocks a room locked after too many wrong PINs – only from this computer's settings window
/// (viewer windows have no IPC; nothing over a connection reaches this).
#[tauri::command]
fn room_unlock(app: AppHandle, id: String) -> Result<(), String> {
    let room = rooms::get(&app, &id).ok_or("Raum nicht gefunden")?;
    pin_guard::reset(&room.id);
    unattended::unlock(&room)?;
    log(&format!("pin_guard: room {} unlocked on this computer", room.id));
    rooms_changed(&app);
    Ok(())
}

/// A room just locked after too many wrong PINs: notification, settings window, tray.
fn room_locked(app: &AppHandle, id: &str) {
    use tauri_plugin_notification::NotificationExt;
    let name = rooms::get(app, id).map(|r| r.name).unwrap_or_default();
    let _ = app
        .notification()
        .builder()
        .title("PeekaView: Link gesperrt")
        .body(format!("„{name}“ ist nach {} falschen PINs gesperrt. Entsperren kannst du ihn unter Feste Links.", pin_guard::MAX_FAILURES))
        .show();
    tray::refresh(app);
    let _ = app.emit("rooms", rooms_list(app.clone()));
}

#[tauri::command]
fn room_delete(app: AppHandle, id: String) -> Result<(), String> {
    let before = rooms::all(&app);
    rooms::delete(&app, &id)?;
    pin_guard::reset(&id);
    rooms_changed(&app);
    unattended::links_changed(&app, &before);
    Ok(())
}

/// Room secret + presenter key of a permanent room – to share into it from the picker.
#[tauri::command]
fn room_keys(app: AppHandle, id: String) -> Result<serde_json::Value, String> {
    let room = rooms::get(&app, &id).ok_or("Raum nicht gefunden")?;
    Ok(serde_json::json!({ "secret": room.secret, "signingKey": room.key }))
}

#[tauri::command]
async fn apps_installed() -> Vec<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(rooms::installed).await.unwrap_or_default()
}

#[tauri::command]
fn rooms_window(app: AppHandle, links: Option<bool>) {
    open_settings(&app, links.unwrap_or(false));
}

#[tauri::command]
async fn transcripts_list() -> Result<Vec<transcripts::Entry>, String> {
    tauri::async_runtime::spawn_blocking(transcripts::list).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn transcript_read(id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || transcripts::read(&id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn transcripts_window(app: AppHandle, id: Option<String>) -> Result<(), String> {
    transcripts::open(&app, id.as_deref())
}

/// The window to manage permanent room links, PINs and remote access.
pub fn open_rooms_window(app: &AppHandle) {
    open_settings(app, false);
}
fn open_settings(app: &AppHandle, links: bool) {
    set_dock(app, true);
    if let Some(w) = app.get_webview_window("rooms") {
        if links { let _ = w.emit("settings-page", "rooms-page"); }
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let _ = tauri::WebviewWindowBuilder::new(app, "rooms", tauri::WebviewUrl::App("desktop/rooms.html".into()))
        .title("PeekaView – Einstellungen")
        .inner_size(640.0, 680.0)
        .min_inner_size(520.0, 480.0)
        .theme(Some(tauri::Theme::Dark))
        .initialization_script(if links { "location.hash='links';" } else { "" })
        .build();
}

/// Join requests: let a viewer in or turn them away (`peer` missing = everybody waiting).
#[tauri::command]
fn admit(app: AppHandle, peer: Option<String>, allow: bool) {
    session::admit(&app, peer, allow);
}

#[tauri::command]
fn peers() -> serde_json::Value {
    session::peers()
}

#[tauri::command]
fn clip_list(app: AppHandle) -> Vec<clip::Meta> {
    session::clip_list(&app)
}

#[tauri::command]
async fn clip_add_paths(app: AppHandle, paths: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || session::clip_add_paths(&app, &paths)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn clip_from_os(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || session::clip_from_os(&app)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn clip_read(app: AppHandle, id: String) -> Result<tauri::ipc::Response, String> {
    session::clip_read(&app, &id).map(tauri::ipc::Response::new)
}

#[tauri::command]
fn clip_set_preview(app: AppHandle, id: String, preview: String) {
    session::clip_set_preview(&app, &id, &preview);
}

#[tauri::command]
async fn clip_copy(app: AppHandle, id: String) -> Result<(), String> {
    session::clip_copy(&app, &id)
}

#[tauri::command]
async fn clip_save(app: AppHandle, id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || session::clip_save(&app, &id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn clip_remove(app: AppHandle, id: String) {
    session::clip_remove(&app, &id);
}

#[tauri::command]
fn clip_window(app: AppHandle, open: Option<bool>) -> Result<bool, String> {
    session::clip_window(&app, open)
}

/// Shows a saved file in Finder / Explorer.
#[tauri::command]
fn reveal(path: String) {
    let path = std::path::Path::new(&path);
    open_path(path.parent().unwrap_or(path));
}

/// The toolbar's grip: move the frameless window with the mouse.
#[tauri::command]
fn toolbar_drag(window: tauri::WebviewWindow) -> Result<(), String> {
    TOOLBAR.lock().unwrap().dragging = true;
    window.start_dragging().map_err(|e| e.to_string())
}

/// The main window moved: remember the bar's new place if the user is dragging it.
fn toolbar_moved(window: &tauri::Window, pos: tauri::PhysicalPosition<i32>) {
    let mut toolbar = TOOLBAR.lock().unwrap();
    if toolbar.dragging {
        let scale = window.scale_factor().unwrap_or(1.0);
        toolbar.anchor = Some((pos.x + (toolbar.bar_left * scale) as i32, pos.y));
    }
}

/// The toolbar goes, PeekaView keeps running in the tray (a click there brings it back).
#[tauri::command]
fn quit(app: AppHandle) {
    session::shutdown(&app, true);
    app.exit(0);
}

#[tauri::command]
fn dismiss_permission(app: AppHandle, kind: String) {
    permissions::dismiss(&app, &kind);
}

#[tauri::command]
fn restart_app(app: AppHandle) {
    // keep the saved state: the share continues after the restart
    session::shutdown(&app, false);
    app.restart();
}

/// Continues a share interrupted by a restart; `null` when there is nothing to continue.
#[tauri::command]
async fn resume(app: AppHandle) -> Result<Option<serde_json::Value>, String> {
    let hosted = session::continue_after_restart(app.clone()).await?;
    // the share continues with its toolbar
    if hosted.is_some() {
        hide_main(&app);
    }
    Ok(hosted)
}

/// Where an OPENAI_API_KEY was found (the key itself never goes to the UI).
#[tauri::command]
fn env_key_status() -> Option<String> {
    recording::env_key().map(|(_, at)| at)
}

#[tauri::command]
async fn start_recording(
    app: AppHandle,
    local: bool,
    key: Option<String>,
    use_env: bool,
    title: String,
    started_label: String,
    file_stamp: String,
) -> Result<String, String> {
    // A speech permission prompt may outlive the share that requested it.
    let expected = session::running(&app)?;
    #[cfg(target_os = "macos")]
    let apple = local && speech::authorize() && speech::available();
    #[cfg(not(target_os = "macos"))]
    let apple = { let _ = local; false };
    let key = if use_env { recording::env_key().map(|(k, _)| k) } else { key.filter(|k| !k.trim().is_empty()) };
    let engine = match (apple, key) {
        #[cfg(target_os = "macos")]
        (true, _) => recording::Engine::Apple,
        (_, Some(key)) => recording::Engine::OpenAi(key),
        _ => recording::Engine::None,
    };
    if matches!(engine, recording::Engine::None) {
        return Err("Keine Spracherkennung verfügbar. Bitte unter Einstellungen → Aufzeichnung & Transkript einrichten.".into());
    }
    if settings::get(&app)["transcript_enabled"] != true { return Err("Transkript ist deaktiviert".into()); }
    let file_stamp: String = file_stamp.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
    let conversation = if let Some(call)=expected.fixed_call.clone() {
        Some(tauri::async_runtime::spawn_blocking(move||fixed_rooms::conversation(&call)).await.map_err(|e|e.to_string())??)
    } else {
        use sha2::{Digest, Sha256};
        let room=rooms::by_secret(&app,&expected.secret);
        Some(recording::Conversation {
            id: room.as_ref().map(|r|r.id.clone()).unwrap_or_else(||format!("link-{:x}",Sha256::digest(expected.secret.as_bytes()))),
            kind: "group".into(),
            name: room.map(|r|r.name).unwrap_or_else(||"Freigabe per Link".into()),
        })
    };
    let opts = recording::Options { title, started_label, file_stamp, engine, conversation };
    let engine=session::start_recording(&app, &expected, opts).map(str::to_string)?;
    if let Some(call)=&expected.fixed_call{let _=app.emit_to(format!("fixed-call-{call}"),"fixed-recording",true);}
    Ok(engine)
}

/// Raw 16 kHz mono PCM (i16 LE) from the PeekaView window's audio mix.
#[tauri::command]
fn recording_audio(app: AppHandle, request: tauri::ipc::Request) {
    if let tauri::ipc::InvokeBody::Raw(bytes) = request.body() {
        session::recording_audio(&app, bytes);
    }
}

#[tauri::command]
async fn stop_recording(app: AppHandle) -> Result<String, String> {
    let handle = app.clone();
    let path = tauri::async_runtime::spawn_blocking(move || session::stop_recording(&handle)).await.map_err(|e| e.to_string())??;
    transcripts::saved(&app, &path);
    Ok(path.display().to_string())
}

/// Opens a file with the default app (the report in the browser).
pub fn open_path(path: &std::path::Path) {
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg(path).spawn();
    #[cfg(target_os = "windows")]
    let _ = std::process::Command::new("cmd").args(["/C", "start", ""]).arg(path).spawn();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = std::process::Command::new("xdg-open").arg(path).spawn();
}

/// "user@computer" of this presenter – shown to viewers next to a permanent room.
pub fn who() -> String {
    static WHO: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    WHO.get_or_init(|| {
        let user = std::env::var("USER").or_else(|_| std::env::var("USERNAME")).unwrap_or_default();
        #[cfg(target_os = "macos")]
        let host = std::process::Command::new("scutil").args(["--get", "ComputerName"]).output().ok().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
        #[cfg(target_os = "windows")]
        let host = std::env::var("COMPUTERNAME").ok();
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let host = std::process::Command::new("hostname").output().ok().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
        let host = host.filter(|h| !h.is_empty()).unwrap_or_else(|| "Computer".into());
        if user.is_empty() { host } else { format!("{user}@{host}") }
    })
    .clone()
}

/// Invitation received via deep link before the UI was ready.
#[tauri::command]
fn take_invite(app: AppHandle) -> Option<serde_json::Value> {
    app.state::<invite::PendingInvite>().0.lock().unwrap().take()
}

#[tauri::command]
fn signal(app: AppHandle, msg: serde_json::Value) {
    session::signal(&app, msg);
}

#[tauri::command]
fn set_mode(app: AppHandle, mode: String) -> Result<(), String> {
    session::set_mode(&app, session::Mode::parse(&mode).ok_or("Unbekannter Modus")?);
    Ok(())
}

/// The overlay's "best size" button: resize a shared window for the viewers.
#[tauri::command]
fn fit_window(app: AppHandle, w: u8) -> Result<(), String> {
    session::fit_window(&app, w)
}

/// Shares other windows / another screen in the running session.
#[tauri::command]
async fn switch_source(app: AppHandle, sources: Vec<String>) -> Result<serde_json::Value, String> {
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || session::switch_sources(&handle, &sources)).await.map_err(|e| e.to_string())??;
    hide_main(&app);
    Ok(result)
}

#[tauri::command]
fn stop_share(app: AppHandle) {
    session::stop(&app, None, true);
}

/// The app's configuration and embedded web assets (one copy for both the app and the helper).
fn context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

/// The helper of the PeekaView service (Windows: SYSTEM in the console session; macOS: the
/// LaunchAgent): Tauri without any window, tray or deep links –
/// waits in the links handed to the service and shares the whole desktop.
fn run_helper() {
    let mut context = context();
    context.config_mut().app.windows.clear();
    tauri::Builder::default()
        .manage(session::SessionState::default())
        .manage(invite::PendingInvite::default())
        .setup(|app| {
            // macOS agent: no Dock icon, no menu bar
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            unattended::helper::start(app.handle());
            Ok(())
        })
        .build(context)
        .expect("error while building the PeekaView helper")
        .run(|_, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                api.prevent_exit();
            }
        });
}

fn main() {
    // service, helper or the elevated setup step: picked from exact flags only
    let role = unattended::role_from_args(&std::env::args().skip(1).collect::<Vec<_>>());
    unattended::set_role(role.clone());
    if let Some(code) = unattended::run_role(&role) {
        std::process::exit(code);
    }
    if unattended::helper() {
        return run_helper();
    }
    tauri::Builder::default()
        // a second launch (e.g. by a deep link on Windows/Linux) hands its URL to the running app
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // a link opens its own window (deep link plugin)
            if !argv.iter().any(|a| a.starts_with("peekaview://")) {
                show_main(app);
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(session::SessionState::default())
        .manage(invite::PendingInvite::default())
        .setup(|app| {
            settings::get(app.handle());
            // wrong PINs per permanent room, kept across restarts
            if let Ok(dir) = app.path().app_data_dir() {
                let handle = app.handle().clone();
                pin_guard::init(&dir.join("pin_guard.json"), move |id| room_locked(&handle, id));
            }
            // macOS asks for local network access right away, not when a phone tries to connect
            local_network::start(app.handle());
            p2p::turn::prefetch();
            fixed_rooms::start(app.handle());
            update::start(app.handle());
            if let Some(flow) = resume::permission_flow(app.handle()) {
                *app.state::<invite::PendingInvite>().0.lock().unwrap() = flow.invite;
            }
            if let Err(e) = tray::create(app.handle()) {
                log(&format!("tray: {e}"));
            }
            // opened by the user: the PeekaView window comes up (later a click on the tray icon);
            // opened for a link: only what the link is for
            if !app.deep_link().get_current().ok().flatten().is_some_and(|urls| !urls.is_empty()) {
                show_main(app.handle());
            }
            // permanent rooms with remote access wait for viewers
            p2p::lobby::sync(app.handle(), false);
            // keep the window out of screen captures (macOS: the capture filter excludes our windows)
            #[cfg(not(target_os = "macos"))]
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.set_content_protected(true);
            }
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            let _ = app.deep_link().register_all();
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    if !fixed_rooms::handle(&handle, &url) && !viewers::handle(&handle, &url) {
                        invite::handle(&handle, &url);
                    }
                }
            });
            // development only: PEEKAVIEW_DEV_SHARE=screen:<id> [PEEKAVIEW_DEV_ROOM=<secret>] starts a share
            #[cfg(debug_assertions)]
            if let Ok(source) = std::env::var("PEEKAVIEW_DEV_SHARE") {
                // never pick up an interrupted share of the presenter instead
                resume::clear(app.handle());
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let opts = session::StartOptions {
                        site: String::new(),
                        name: "Dev".into(),
                        sources: source.split(',').map(str::to_string).collect(),
                        room: std::env::var("PEEKAVIEW_DEV_ROOM").ok(),
                        color: None,
                        relays: vec![],
                        ice: None,
                        turn_urls: vec![],
                        turn_secret: None,
                        signing_key: std::env::var("PEEKAVIEW_DEV_KEY").ok(),
                        admitted: vec![],
                        remote: None,
                        fixed_call: None,
                    };
                    let result = session::start(handle.clone(), opts).await;
                    crate::log(&format!("dev share: {result:?}"));
                    if let Ok(mode) = std::env::var("PEEKAVIEW_DEV_MODE") {
                        if let Some(mode) = session::Mode::parse(&mode) {
                            session::set_mode(&handle, mode);
                        }
                    }
                    // PEEKAVIEW_DEV_ADMIT=<seconds>: lets every waiting viewer in after that delay
                    if let Some(delay) = std::env::var("PEEKAVIEW_DEV_ADMIT").ok().and_then(|d| d.parse::<u64>().ok()) {
                        loop {
                            tokio::time::sleep(std::time::Duration::from_secs(delay)).await;
                            session::admit(&handle, None, true);
                        }
                    }
                });
            }
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                for url in urls {
                    if !fixed_rooms::handle(app.handle(), &url) && !viewers::handle(app.handle(), &url) {
                        invite::handle(app.handle(), &url);
                    }
                }
            }
            // started into the tray (resumed share, login item): no Dock icon
            sync_dock(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![list_sources,
            highlight,
            toolbar_resize,
            toolbar_drag,
            toolbar_dock_move,
            live_info,
            show_picker,
            hide_window,
            toast,
            log_js,
            start_share,
            fixed_rooms::fixed_room_window,
            fixed_rooms::fixed_room_configure,
            fixed_rooms::fixed_access_options,
            fixed_rooms::fixed_access_configure,
            fixed_rooms::fixed_share_picker,
            fixed_rooms::fixed_stop_share,
            fixed_rooms::fixed_recording_enabled,
            fixed_rooms::fixed_recording_audio,
            take_invite,
            set_mode,
            signal,
            stop_share,
            switch_source,
            permission_status,
            local_network_status,
            open_local_network_settings,
            main_ready,
            main_requested,
            request_permission,
            open_permission_settings,
            drag_app,
            dismiss_permission,
            fit_window,
            drag_window,
            peers,
            admit,
            get_settings,
            copy_text,
            set_settings,
            rooms_list,
            room_save,
            room_pin,
            room_unlock,
            room_renew,
            room_delete,
            room_keys,
            apps_installed,
            rooms_window,
            transcripts_window,
            transcripts_list,
            transcript_read,
            clip_list,
            clip_add_paths,
            clip_from_os,
            clip_read,
            clip_set_preview,
            clip_copy,
            clip_save,
            clip_remove,
            clip_window,
            reveal,
            quit,
            restart_app,
            update::update_available,
            update::install_update,
            resume,
            env_key_status,
            start_recording,
            recording_audio,
            stop_recording,
            unattended::unattended_status,
            unattended::unattended_set])
        .on_window_event(|window, event| {
            if in_dock(window.label()) && matches!(event, WindowEvent::Focused(_) | WindowEvent::Destroyed | WindowEvent::CloseRequested { .. }) {
                sync_dock(window.app_handle());
            }
            // the share and settings windows lie above the red frames while one works in them;
            // once another app is in front they are ordinary windows again
            #[cfg(target_os = "macos")]
            if let (WindowEvent::Focused(focused), "main" | "rooms") = (event, window.label()) {
                if let Ok(ns) = window.ns_window() {
                    unsafe { macos::above_frames(ns, *focused) };
                }
            }
            if let (WindowEvent::Moved(pos), "toolbar") = (event, window.label()) {
                toolbar_moved(window, *pos);
                return;
            }
            let WindowEvent::CloseRequested { api, .. } = event else { return };
            match window.label() {
                // closing the window hides it – PeekaView keeps running in the tray (quit from its menu)
                "main" => {
                    api.prevent_close();
                    let _ = window.hide();
                }
                "permission" if !permissions::may_close() => api.prevent_close(),
                _ => {}
            }
        })
        .build(context())
        .expect("error while building PeekaView")
        .run(|app, event| {
            // quit by the OS (e.g. "Beenden & erneut öffnen" after granting a permission):
            // keep the saved state so the share continues on the next launch
            if let tauri::RunEvent::Exit = event {
                session::shutdown(app, false);
            }
        });
}
