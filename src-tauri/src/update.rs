//! Updates from GitHub's releases. The updater refuses any file that isn't
//! signed with Delve's key, whose public half is in tauri.conf.json.

use crate::Res;
use std::{sync::Mutex, time::Duration};
use tauri::{ipc::Channel, AppHandle, State};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

const RELEASES: &str = "https://github.com/LucasSMPL/Delve/releases/latest";

/// The update that was found, until it's installed.
#[derive(Default)]
pub struct Found(Mutex<Option<Update>>);

/// The newer version, if there is one.
#[tauri::command]
pub async fn check_update(app: AppHandle, found: State<'_, Found>) -> Res<Option<String>> {
    let updater = app.updater_builder().timeout(Duration::from_secs(20)).build().map_err(|e| e.to_string())?;
    let update = updater.check().await.map_err(|_| "Couldn't check for updates. Try again later.")?;
    let version = update.as_ref().map(|u| u.version.clone());
    *found.0.lock().unwrap() = update;
    Ok(version)
}

/// Download it and swap the app on disk. The running one carries on until it's restarted.
#[tauri::command]
pub async fn install_update(found: State<'_, Found>, progress: Channel<f64>) -> Res<()> {
    let update = found.0.lock().unwrap().clone().ok_or("Check for updates again first.")?;
    // macOS runs a freshly downloaded app from a read-only copy until it's moved.
    let here = std::env::current_exe().map_err(|e| e.to_string())?;
    if here.starts_with("/Volumes") || here.to_string_lossy().contains("/AppTranslocation/") {
        return Err("Move Delve to your Applications folder, then open it again to update.".into());
    }
    let mut got = 0;
    let step = |n: usize, total: Option<u64>| {
        got += n;
        let _ = progress.send(total.map_or(0.0, |t| got as f64 / t.max(1) as f64));
    };
    update.download_and_install(step, || {}).await.map_err(|e| match e {
        Error::Minisign(_) | Error::Base64(_) | Error::SignatureUtf8(_) => "That update isn't signed by Delve, so it wasn't installed.",
        _ => "Couldn't install the update. You can download it from GitHub instead.",
    })?;
    Ok(())
}

#[tauri::command]
pub fn restart_app(app: AppHandle) {
    app.restart()
}

#[tauri::command]
pub fn show_release() -> Res<()> {
    std::process::Command::new("/usr/bin/open").arg(RELEASES).status().map(|_| ()).map_err(|e| e.to_string())
}

/// Releases are called 1.0, not 1.0.0.
#[tauri::command]
pub fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
