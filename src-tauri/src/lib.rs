mod agents;
mod digest;
mod favicon;
mod http;
mod mcp;
mod store;
mod update;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, path::PathBuf, sync::Mutex};
use tauri::{
    menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu},
    AppHandle, Emitter, Manager, State,
};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::oneshot;

type Res<T> = Result<T, String>;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    layout: String,
    follow_redirects: bool,
    verify_tls: bool,
    site_icons: bool,
    check_updates: bool,
    copy_as: String,
    projects_dir: PathBuf,
}

impl Default for Settings {
    fn default() -> Self {
        // Not ~/Documents: that folder is often synced to iCloud, and requests can hold tokens.
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
        Settings {
            layout: "side".into(),
            follow_redirects: true,
            verify_tls: true,
            site_icons: true,
            check_updates: true,
            copy_as: "curl".into(),
            projects_dir: home.join("Delve"),
        }
    }
}

const IDENTIFIER: &str = "app.delve.client";

/// Same place as Tauri's app_data_dir, for when there is no app running.
fn data_dir() -> PathBuf {
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    home.join("Library/Application Support").join(IDENTIFIER)
}

fn saved_settings() -> Settings {
    std::fs::read(data_dir().join("settings.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

pub fn mcp() {
    mcp::serve()
}

#[derive(Default)]
struct App {
    settings: Mutex<Settings>,
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
    running: Mutex<HashMap<String, oneshot::Sender<()>>>,
    /// Full body of each tab's last response, for "Save response".
    bodies: Mutex<HashMap<String, Vec<u8>>>,
    /// Icons looked up since launch, by site, so importing doesn't fetch what its preview just did.
    icons: Mutex<HashMap<String, Option<Vec<u8>>>>,
}

impl App {
    fn on_disk<T>(&self, f: impl FnOnce(&std::path::Path) -> Res<T>) -> Res<T> {
        let root = self.settings.lock().unwrap().projects_dir.clone();
        store::locked(&data_dir(), || f(&root))
    }
}

/// Tell the UI when the projects folder changes: an agent, git, or Finder.
fn watch(app: &AppHandle) {
    use notify::{EventKind, RecursiveMode, Watcher};
    let state = app.state::<App>();
    let root = state.settings.lock().unwrap().projects_dir.clone();
    let _ = std::fs::create_dir_all(&root);
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let made = notify::recommended_watcher(move |e: notify::Result<notify::Event>| {
        if e.is_ok_and(|e| !matches!(e.kind, EventKind::Access(_))) {
            let _ = tx.send(());
        }
    })
    .and_then(|mut w| w.watch(&root, RecursiveMode::Recursive).map(|_| w));
    // Dropping the previous watcher closes its channel, which ends its thread.
    *state.watcher.lock().unwrap() = made.ok();
    let app = app.clone();
    std::thread::spawn(move || {
        while rx.recv().is_ok() {
            std::thread::sleep(std::time::Duration::from_millis(150));
            while rx.try_recv().is_ok() {}
            let _ = app.emit("projects-changed", ());
        }
    });
}

/// What to give an agent so it can start `Delve mcp`.
#[tauri::command]
fn mcp_path() -> Res<String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
    // From a disk image, or a copy macOS runs from a temporary place, the path won't last.
    if exe.starts_with("/Volumes/") || exe.contains("/AppTranslocation/") {
        return Err("Move Delve to Applications first, then connect".into());
    }
    Ok(exe)
}

/// Cursor shows what it's about to add and asks before installing it.
fn cursor_link(path: &str) -> String {
    use base64::Engine;
    let config = serde_json::json!({ "command": path, "args": ["mcp"] }).to_string();
    // URL-encode the characters of standard base64 that mean something in a query.
    let config = base64::engine::general_purpose::STANDARD.encode(config).replace('+', "%2B").replace('/', "%2F").replace('=', "%3D");
    format!("cursor://anysphere.cursor-deeplink/mcp/install?name=delve&config={config}")
}

#[tauri::command]
fn list_agents() -> Vec<agents::Agent> {
    agents::list(&data_dir())
}

#[tauri::command]
fn connect_cursor() -> Res<()> {
    let status = std::process::Command::new("/usr/bin/open").arg(cursor_link(&mcp_path()?)).status();
    status.is_ok_and(|s| s.success()).then_some(()).ok_or("Couldn't open Cursor. Is it installed?".into())
}

fn data_file(app: &AppHandle, name: &str) -> Res<PathBuf> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(name))
}

#[tauri::command]
fn get_settings(app: State<App>) -> Settings {
    app.settings.lock().unwrap().clone()
}

#[tauri::command]
fn set_settings(handle: AppHandle, app: State<App>, settings: Settings) -> Res<()> {
    let json = serde_json::to_vec_pretty(&settings).map_err(|e| e.to_string())?;
    store::write_private(&data_file(&handle, "settings.json")?, &json)?;
    let moved = std::mem::replace(&mut *app.settings.lock().unwrap(), settings.clone()).projects_dir != settings.projects_dir;
    if moved {
        watch(&handle);
    }
    Ok(())
}

/// Small UI state (open tabs, history) kept outside the projects folder.
fn state_name(key: &str) -> Res<&'static str> {
    match key {
        "session" => Ok("session.json"),
        "history" => Ok("history.json"),
        _ => Err("Unknown state".into()),
    }
}

#[tauri::command]
fn load_state(handle: AppHandle, key: String) -> Res<Value> {
    let path = data_file(&handle, state_name(&key)?)?;
    Ok(std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null))
}

#[tauri::command]
fn save_state(handle: AppHandle, key: String, value: Value) -> Res<()> {
    let bytes = serde_json::to_vec(&value).map_err(|e| e.to_string())?;
    store::write_private(&data_file(&handle, state_name(&key)?)?, &bytes)
}

#[tauri::command]
fn load_tree(app: State<App>) -> Res<Vec<store::Node>> {
    app.on_disk(store::load_tree)
}

#[tauri::command]
fn create_folder(app: State<App>, parent: String, name: String, look: Option<store::Look>) -> Res<String> {
    app.on_disk(|r| {
        let id = store::create_folder(r, &parent, &name)?;
        if let Some(look) = &look {
            store::set_look(r, &id, look)?;
        }
        Ok(id)
    })
}

#[tauri::command]
fn set_look(app: State<App>, id: String, look: store::Look) -> Res<()> {
    app.on_disk(|r| store::set_look(r, &id, &look))
}

async fn site_icon(app: &App, site: &str) -> Res<Option<Vec<u8>>> {
    let known = app.icons.lock().unwrap().get(site).cloned();
    if let Some(icon) = known {
        return Ok(icon);
    }
    let icon = favicon::find(site).await?;
    app.icons.lock().unwrap().insert(site.into(), icon.clone());
    Ok(icon)
}

/// The icon as a data: URL, for a project that isn't imported yet.
#[tauri::command]
async fn preview_icon(app: State<'_, App>, site: String) -> Res<Option<String>> {
    Ok(site_icon(&app, &site).await?.and_then(|b| favicon::data_url(&b)))
}

/// Look up the icon of the site behind a project's API and save it with the project.
#[tauri::command]
async fn find_icon(app: State<'_, App>, id: String, site: String) -> Res<()> {
    let icon = site_icon(&app, &site).await?;
    app.on_disk(|r| store::set_favicon(r, &id, &site, icon.as_deref()))
}

#[tauri::command]
fn create_request(app: State<App>, parent: String, name: String, request: Value) -> Res<String> {
    app.on_disk(|r| store::create_request(r, &parent, &name, &request))
}

#[tauri::command]
fn save_request(app: State<App>, id: String, request: Value) -> Res<()> {
    app.on_disk(|r| store::save_request(r, &id, &request))
}

#[tauri::command]
fn import_nodes(app: State<App>, nodes: Vec<store::NewNode>) -> Res<Vec<String>> {
    app.on_disk(|r| store::import_nodes(r, "", &nodes))
}

#[tauri::command]
fn rename_node(app: State<App>, id: String, name: String) -> Res<String> {
    app.on_disk(|r| store::rename(r, &id, &name))
}

#[tauri::command]
fn move_node(app: State<App>, id: String, parent: String, before: Option<String>) -> Res<String> {
    app.on_disk(|r| store::move_node(r, &id, &parent, before.as_deref()))
}

#[tauri::command]
fn delete_node(app: State<App>, id: String) -> Res<()> {
    app.on_disk(|r| store::delete(r, &id))
}

#[tauri::command]
fn reveal_node(app: State<App>, id: String) -> Res<()> {
    let path = app.on_disk(|r| store::path_of(r, &id))?;
    std::process::Command::new("open").arg("-R").arg(path).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// Download an API spec to import from a link.
#[tauri::command]
async fn fetch_file(url: String, header: Option<(String, String)>, verify_tls: bool) -> Result<http::Fetched, http::Failure> {
    http::fetch(&url, header, verify_tls).await
}

#[tauri::command]
async fn send_request(app: State<'_, App>, tab: String, request: http::WireRequest) -> Result<http::WireResponse, http::Failure> {
    let (tx, rx) = oneshot::channel();
    // Replacing a sender drops it, which cancels that tab's earlier request.
    app.running.lock().unwrap().insert(tab.clone(), tx);
    app.bodies.lock().unwrap().remove(&tab);
    let (res, bytes) = tokio::select! {
        r = http::send(request) => {
            app.running.lock().unwrap().remove(&tab);
            r?
        }
        _ = rx => return Err(http::Failure::new("Cancelled", "")),
    };
    app.bodies.lock().unwrap().insert(tab, bytes);
    Ok(res)
}

#[tauri::command]
fn cancel_request(app: State<App>, tab: String) {
    app.running.lock().unwrap().remove(&tab);
}

/// The tab is gone: stop its request and free its body.
#[tauri::command]
fn close_tab(app: State<App>, tab: String) {
    app.running.lock().unwrap().remove(&tab);
    app.bodies.lock().unwrap().remove(&tab);
}

#[tauri::command]
async fn save_response(handle: AppHandle, app: State<'_, App>, tab: String, name: String) -> Res<bool> {
    let bytes = app.bodies.lock().unwrap().get(&tab).cloned().ok_or("Send the request again to save it")?;
    let Some(path) = handle.dialog().file().set_file_name(name).blocking_save_file() else {
        return Ok(false);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, bytes).map_err(|e| format!("Couldn't save {}: {e}", path.display()))?;
    Ok(true)
}

#[tauri::command]
async fn pick_folder(handle: AppHandle) -> Option<PathBuf> {
    handle.dialog().file().blocking_pick_folder()?.into_path().ok()
}

#[tauri::command]
async fn pick_file(handle: AppHandle) -> Option<PathBuf> {
    handle.dialog().file().blocking_pick_file()?.into_path().ok()
}

/// The webview only allows clipboard writes right after a click, which a menu shortcut isn't.
#[tauri::command]
fn copy_text(text: String) -> Res<()> {
    use std::io::Write;
    let mut p = std::process::Command::new("/usr/bin/pbcopy")
        .env("LC_CTYPE", "UTF-8")
        .stdin(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    p.stdin.take().ok_or("No clipboard")?.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    p.wait().map_err(|e| e.to_string())?;
    Ok(())
}

fn menu(h: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, label: &str, key: &str| MenuItem::with_id(h, id, label, true, Some(key));
    let sep = || PredefinedMenuItem::separator(h);
    // Releases are called 1.0, not 1.0.0. An empty second version hides macOS's "(build)".
    let version = env!("CARGO_PKG_VERSION");
    let version = version.strip_suffix(".0").unwrap_or(version);
    let about = AboutMetadata { version: Some(version.into()), short_version: Some(String::new()), ..Default::default() };
    Menu::with_items(
        h,
        &[
            &Submenu::with_items(
                h,
                "Delve",
                true,
                &[
                    &PredefinedMenuItem::about(h, None, Some(about))?,
                    &MenuItem::with_id(h, "check-updates", "Check for Updates…", true, None::<&str>)?,
                    &sep()?,
                    &item("settings", "Settings…", "Cmd+,")?,
                    &sep()?,
                    &PredefinedMenuItem::hide(h, None)?,
                    &PredefinedMenuItem::hide_others(h, None)?,
                    &sep()?,
                    &PredefinedMenuItem::quit(h, None)?,
                ],
            )?,
            &Submenu::with_items(
                h,
                "File",
                true,
                &[
                    &item("new-request", "New Request", "Cmd+T")?,
                    &item("new-project", "New Project…", "Cmd+Shift+N")?,
                    &item("import", "Import…", "Cmd+O")?,
                    &sep()?,
                    &item("save", "Save", "Cmd+S")?,
                    &item("close-tab", "Close Tab", "Cmd+W")?,
                ],
            )?,
            &Submenu::with_items(
                h,
                "Edit",
                true,
                &[
                    &PredefinedMenuItem::undo(h, None)?,
                    &PredefinedMenuItem::redo(h, None)?,
                    &sep()?,
                    &PredefinedMenuItem::cut(h, None)?,
                    &PredefinedMenuItem::copy(h, None)?,
                    &PredefinedMenuItem::paste(h, None)?,
                    &PredefinedMenuItem::select_all(h, None)?,
                ],
            )?,
            &Submenu::with_items(
                h,
                "Request",
                true,
                &[
                    &item("send", "Send", "Cmd+Enter")?,
                    &item("copy-code", "Copy as Code", "Cmd+Shift+C")?,
                    &item("focus-url", "Edit URL", "Cmd+L")?,
                ],
            )?,
            &Submenu::with_items(
                h,
                "View",
                true,
                &[
                    &item("palette", "Search or Run…", "Cmd+K")?,
                    &item("toggle-sidebar", "Toggle Sidebar", "Cmd+B")?,
                    &item("toggle-layout", "Switch Layout", "Cmd+\\")?,
                    &sep()?,
                    &PredefinedMenuItem::fullscreen(h, None)?,
                ],
            )?,
            &Submenu::with_items(h, "Window", true, &[&PredefinedMenuItem::minimize(h, None)?, &PredefinedMenuItem::maximize(h, None)?])?,
        ],
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(App::default())
        .manage(update::Found::default())
        .menu(menu)
        .on_menu_event(|app, e| {
            let _ = app.emit("menu", e.id().as_ref());
        })
        .setup(|app| {
            *app.state::<App>().settings.lock().unwrap() = saved_settings();
            watch(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            update::check_update,
            update::install_update,
            update::restart_app,
            update::show_release,
            update::app_version,
            connect_cursor,
            list_agents,
            get_settings,
            set_settings,
            load_state,
            save_state,
            load_tree,
            create_folder,
            set_look,
            preview_icon,
            find_icon,
            create_request,
            save_request,
            import_nodes,
            fetch_file,
            rename_node,
            move_node,
            delete_node,
            reveal_node,
            send_request,
            cancel_request,
            close_tab,
            save_response,
            pick_folder,
            pick_file,
            copy_text,
            mcp_path
        ])
        .run(tauri::generate_context!())
        .expect("error while running Delve");
}

#[cfg(test)]
mod tests {
    #[test]
    fn cursor_link_carries_the_command() {
        use base64::Engine;
        let link = super::cursor_link("/Applications/Délve >>> ???.app/Delve");
        let url = reqwest::Url::parse(&link).unwrap();
        let get = |k: &str| url.query_pairs().find(|(n, _)| n == k).unwrap().1.into_owned();
        let config = base64::engine::general_purpose::STANDARD.decode(get("config")).unwrap();
        let config: serde_json::Value = serde_json::from_slice(&config).unwrap();
        assert_eq!((url.host_str(), url.path(), get("name").as_str()), (Some("anysphere.cursor-deeplink"), "/mcp/install", "delve"));
        assert_eq!(config, serde_json::json!({ "command": "/Applications/Délve >>> ???.app/Delve", "args": ["mcp"] }));
    }
}
