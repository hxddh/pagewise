//! Updating in place on Windows and Linux (46.0).
//!
//! Until 45 a newer release was offered as a link to its page, and the reader
//! downloaded the installer. On Windows and Linux PageWise can now fetch the
//! new installer, check its signature against the key compiled in here, and
//! restart into it. macOS keeps the link: an app that is not notarized and
//! replaces itself is stopped by Gatekeeper a second time
//! (docs/reviews/2026-12-14-pagewise-v46-next-major-review.md §5.3, §9).
//!
//! It is on only in a build made with `PAGEWISE_UPDATER_PUBKEY` set, the public
//! half of the key the release workflow signs installers with
//! (docs/RELEASE.md). Without it — every build until the key exists, and every
//! local build — the plugin is not registered, `supported` says no, and the
//! offer stays a link.

/// The public key installers are checked against: set at build time, never read at run time.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
const PUBKEY: Option<&str> = option_env!("PAGEWISE_UPDATER_PUBKEY");

/// The key, when this build has one worth using.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn pubkey() -> Option<&'static str> {
    PUBKEY.map(str::trim).filter(|k| !k.is_empty())
}

/// The updater plugin, on the platforms and in the builds that update in place.
#[cfg(any(windows, target_os = "linux"))]
pub fn register<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    match pubkey() {
        Some(key) => builder.plugin(tauri_plugin_updater::Builder::new().pubkey(key).build()),
        None => builder,
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn register<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder
}

/// Whether a newer release can be installed from inside the app.
#[tauri::command]
pub fn app_update_supported() -> bool {
    cfg!(any(windows, target_os = "linux")) && pubkey().is_some()
}

/// The release downloaded and checked, waiting for the app to save before it
/// is installed: `app_update_download` fills it, `app_update_install` takes it.
#[cfg(any(windows, target_os = "linux"))]
static STAGED: std::sync::Mutex<Option<(tauri_plugin_updater::Update, Vec<u8>)>> =
    std::sync::Mutex::new(None);

/// Download the release the reader was offered and check its signature,
/// without installing it. `version` is the one the offer named: if the
/// update manifest now names another, nothing is downloaded and the offer's
/// link is the way instead. Installing is a second step (`app_update_install`)
/// so the app can stop a running answer and save first: the Windows installer
/// ends the process, and a restart does not pass through the window's close.
#[tauri::command]
pub async fn app_update_download(app: tauri::AppHandle, version: String) -> Result<(), String> {
    #[cfg(any(windows, target_os = "linux"))]
    {
        use tauri_plugin_updater::UpdaterExt;
        if pubkey().is_none() {
            return Err("This build does not update in place".into());
        }
        let update = app
            .updater()
            .map_err(|e| e.to_string())?
            .check()
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "No newer release to install".to_string())?;
        if !same_version(&update.version, &version) {
            return Err(format!(
                "The release to install is {}, not {version}",
                update.version
            ));
        }
        let bytes = update
            .download(|_, _| {}, || {})
            .await
            .map_err(|e| e.to_string())?;
        *STAGED.lock().map_err(|e| e.to_string())? = Some((update, bytes));
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = (app, version);
        Err("This platform updates from the release page".into())
    }
}

/// Install the release `app_update_download` staged. The app calls this only
/// once its work is saved (exit-flush.ts), as on Windows the installer ends
/// the process; elsewhere the app saves again and calls `app_update_restart`,
/// since the reader may have worked on behind the password prompt.
///
/// Async, the install on a blocking thread (47.1.0): it was a sync command, so
/// it ran on the main thread, and on Linux the .deb install waits on a
/// pkexec/zenity password prompt — the window stopped answering behind it.
/// A failed install (a cancelled prompt, say) puts the download back, so a
/// second try does not need a second download.
#[tauri::command]
pub async fn app_update_install() -> Result<(), String> {
    #[cfg(any(windows, target_os = "linux"))]
    {
        tauri::async_runtime::spawn_blocking(|| {
            install_staged(&STAGED, |(update, bytes)| {
                update.install(bytes).map_err(|e| e.to_string())
            })
        })
        .await
        .map_err(|e| format!("Task join failed: {e}"))?
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        Err("This platform updates from the release page".into())
    }
}

/// Restart into the release `app_update_install` put in place.
#[tauri::command]
pub fn app_update_restart(app: tauri::AppHandle) {
    app.restart();
}

/// Take what is staged in `slot` and install it; on failure put it back,
/// unless a newer download was staged meanwhile.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn install_staged<T>(
    slot: &std::sync::Mutex<Option<T>>,
    install: impl FnOnce(&T) -> Result<(), String>,
) -> Result<(), String> {
    let staged = slot
        .lock()
        .map_err(|e| e.to_string())?
        .take()
        .ok_or_else(|| "No release has been downloaded".to_string())?;
    let outcome = install(&staged);
    if outcome.is_err() {
        let mut guard = slot.lock().unwrap_or_else(|p| p.into_inner());
        if guard.is_none() {
            *guard = Some(staged);
        }
    }
    outcome
}

/// `46.1.0` and `v46.1.0` are one version.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn same_version(a: &str, b: &str) -> bool {
    let norm = |v: &str| v.trim().trim_start_matches(['v', 'V']).to_string();
    norm(a) == norm(b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare_without_the_v() {
        assert!(same_version("46.1.0", "v46.1.0"));
        assert!(!same_version("46.1.0", "46.0.9"));
    }

    #[test]
    fn a_failed_install_keeps_the_download_for_another_try() {
        let slot = std::sync::Mutex::new(Some(("47.1.0", vec![1u8, 2, 3])));
        let err = install_staged(&slot, |_| Err("cancelled".into())).unwrap_err();
        assert_eq!(err, "cancelled");
        assert_eq!(
            slot.lock().unwrap().as_ref().unwrap().0,
            "47.1.0",
            "put back"
        );
        // A success consumes it; nothing staged is an error.
        install_staged(&slot, |(v, bytes)| {
            assert_eq!((*v, bytes.len()), ("47.1.0", 3));
            Ok(())
        })
        .unwrap();
        assert!(slot.lock().unwrap().is_none());
        assert!(install_staged(&slot, |_| Ok(())).is_err());
        // A newer download staged during a failed install is kept, not replaced.
        let slot = std::sync::Mutex::new(Some(("old", Vec::<u8>::new())));
        let _ = install_staged(&slot, |_| {
            // The lock is free while installing.
            *slot.lock().unwrap() = Some(("newer", Vec::new()));
            Err("failed".into())
        });
        assert_eq!(slot.lock().unwrap().as_ref().unwrap().0, "newer");
    }

    #[test]
    fn a_build_without_a_key_does_not_update_in_place() {
        // CI and local builds carry no key.
        if PUBKEY.is_none() {
            assert!(!app_update_supported());
        }
    }
}
