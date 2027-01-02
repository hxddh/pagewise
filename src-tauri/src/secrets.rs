//! API keys, one per model connection (v45, `docs/MODEL-CONFIG.md`).
//!
//! A key is stored under its connection id (`c_` + 4–16 lowercase letters or
//! digits) together with the origin (`scheme://host:port`) of the base URL it
//! was saved for. Both live in Rust-only storage — the OS keychain, or on macOS
//! ad-hoc builds a vault file the webview's store commands cannot name — so
//! rewriting `models.json` can never redirect a stored key: `model_proxy`
//! sends it only to its bound origin. The key itself never goes back to the
//! webview; it learns only whether one is stored.

use std::collections::BTreeMap;
#[cfg(any(target_os = "macos", test))]
use std::path::Path;
#[cfg(target_os = "macos")]
use std::path::PathBuf;
#[cfg(any(target_os = "macos", test))]
use std::sync::atomic::AtomicU64;
use std::sync::{LazyLock, Mutex};

#[cfg(any(not(target_os = "macos"), test))]
use keyring::Entry;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;
#[cfg(target_os = "macos")]
use tauri::Manager;

#[cfg(any(not(target_os = "macos"), test))]
const SERVICE: &str = "pagewise";
#[cfg(any(not(target_os = "macos"), test))]
const VAULT_ACCOUNT: &str = "api-keys-v2";
/// Stored under `app_data_dir` on macOS ad-hoc builds (27.0, Scheme A).
/// Deliberately NOT `.json`: `store_io::store_file_name` rejects non-`.json`
/// names, so no script in the webview can read or write this file directly.
#[cfg(any(target_os = "macos", test))]
pub(crate) const VAULT_FILE_NAME: &str = "api-keys.vault";

/// Upper bound on a single API key so the consolidated Windows Credential
/// Manager `CRED_MAX_CREDENTIAL_BLOB_SIZE` (2,560 bytes) is never overrun by an
/// accidental clipboard paste (28.0).
pub(crate) const MAX_API_KEY_BYTES: usize = 2048;

/// What the webview may hold in place of a key that is stored (39.0): the key
/// itself never crosses into it. A write of this value is refused so it can
/// never replace the key, and `model_proxy` never sends it.
pub(crate) const STORED_KEY_PLACEHOLDER: &str = "pagewise-stored-key";

/// Process-wide mutex serializing all credential reads/writes so concurrent
/// `spawn_blocking` callers never race on vault updates or stack duplicate OS
/// keychain prompts.
static VAULT_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));
#[cfg(any(target_os = "macos", test))]
static VAULT_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// A stored key and the origin it is bound to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StoredKey {
    pub key: String,
    /// Normalized `scheme://host:port` (`model_proxy::origin_of`).
    pub origin: String,
}

/// Everything in the vault: key and bound origin by connection id. Entries
/// under any other name (the pre-v45 provider names) are dropped on the next
/// write and never read.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct VaultPayload {
    #[serde(default)]
    keys: BTreeMap<String, String>,
    #[serde(default)]
    origins: BTreeMap<String, String>,
}

impl VaultPayload {
    fn get(&self, connection: &str) -> Option<StoredKey> {
        let key = self.keys.get(connection)?;
        let origin = self.origins.get(connection)?;
        (!key.is_empty() && !origin.is_empty()).then(|| StoredKey {
            key: key.clone(),
            origin: origin.clone(),
        })
    }

    /// Keep only complete entries under valid connection ids.
    fn prune(&mut self) {
        let keep: Vec<String> = self
            .keys
            .keys()
            .filter(|id| validate_connection_id(id).is_ok() && self.get(id).is_some())
            .cloned()
            .collect();
        self.keys.retain(|id, _| keep.contains(id));
        self.origins.retain(|id, _| keep.contains(id));
    }

    fn put(&mut self, connection: &str, stored: &StoredKey) {
        self.prune();
        self.keys.insert(connection.to_string(), stored.key.clone());
        self.origins
            .insert(connection.to_string(), stored.origin.clone());
    }

    fn remove(&mut self, connection: &str) {
        self.prune();
        self.keys.remove(connection);
        self.origins.remove(connection);
    }
}

fn lock_vault() -> std::sync::MutexGuard<'static, ()> {
    match VAULT_LOCK.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

/// A connection id: `c_` and 4–16 lowercase ASCII letters or digits
/// (`CONNECTION_ID_RE` in `src/model/types.ts`). Anything else is refused, so
/// no junk or old provider-named entry is ever read or written.
pub(crate) fn validate_connection_id(connection: &str) -> Result<(), String> {
    let valid = connection.strip_prefix("c_").is_some_and(|rest| {
        (4..=16).contains(&rest.len())
            && rest
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    });
    if valid {
        Ok(())
    } else {
        Err("Invalid connection id".to_string())
    }
}

fn validate_api_key(key: &str) -> Result<&str, String> {
    let trimmed = key.trim();
    if trimmed.is_empty() || trimmed == STORED_KEY_PLACEHOLDER {
        return Err("Refusing to store an empty or placeholder API key".to_string());
    }
    if trimmed.len() > MAX_API_KEY_BYTES {
        return Err("API key exceeds maximum length".to_string());
    }
    if !trimmed.bytes().all(|b| (0x21..0x7f).contains(&b)) {
        return Err("API key contains invalid whitespace or non-ASCII characters".to_string());
    }
    Ok(trimmed)
}

/// Everything `set_api_key` checks before it touches the store: the id, the
/// key, and a base URL whose origin the key is bound to.
fn prepare_key(connection: &str, key: &str, base_url: &str) -> Result<StoredKey, String> {
    validate_connection_id(connection)?;
    let key = validate_api_key(key)?;
    let base_url = base_url.trim();
    if base_url.is_empty() {
        return Err("A base URL is required to store an API key".to_string());
    }
    let origin = crate::model_proxy::origin_of(base_url)
        .ok_or_else(|| "The base URL must be an http or https address".to_string())?;
    Ok(StoredKey {
        key: key.to_string(),
        origin,
    })
}

#[cfg(any(not(target_os = "macos"), test))]
fn vault_entry() -> Result<Entry, String> {
    Entry::new(SERVICE, VAULT_ACCOUNT).map_err(|e| e.to_string())
}

#[cfg(any(target_os = "macos", test))]
fn vault_backup_path(path: &Path) -> std::path::PathBuf {
    let mut os = path.as_os_str().to_os_string();
    os.push(".bak");
    std::path::PathBuf::from(os)
}

/// A `.bak` written before 47.1 can still hold a key deleted or replaced since:
/// one with anything the vault no longer has, or a key bound to another address, is written again from the vault.
#[cfg(any(target_os = "macos", test))]
fn drop_stale_backup(path: &Path, vault: &VaultPayload) {
    let bak = vault_backup_path(path);
    let Ok(bytes) = std::fs::read(&bak) else {
        return;
    };
    let stale = serde_json::from_slice::<VaultPayload>(&bytes).map_or(true, |old| {
        old.keys
            .iter()
            .any(|(id, key)| vault.keys.get(id) != Some(key))
            || old
                .origins
                .iter()
                .any(|(id, origin)| vault.origins.get(id) != Some(origin))
    });
    if stale {
        let _ = write_vault_file(path, vault, Backup::Mirror);
    }
}

#[cfg(any(target_os = "macos", test))]
fn read_vault_file(path: &Path) -> Result<VaultPayload, String> {
    match std::fs::read(path) {
        Ok(bytes) => match serde_json::from_slice::<VaultPayload>(&bytes) {
            Ok(v) => {
                drop_stale_backup(path, &v);
                Ok(v)
            }
            Err(primary_err) => {
                // Fall back to rolling `.bak` when the primary vault was corrupted externally (30.0).
                let bak = vault_backup_path(path);
                if let Ok(bak_bytes) = std::fs::read(&bak) {
                    if let Ok(recovered) = serde_json::from_slice::<VaultPayload>(&bak_bytes) {
                        let _ = write_vault_file(path, &recovered, Backup::Rolling);
                        return Ok(recovered);
                    }
                }
                Err(format!(
                    "Corrupt credential vault {}: {primary_err}",
                    path.display()
                ))
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let bak = vault_backup_path(path);
            if let Ok(bak_bytes) = std::fs::read(&bak) {
                if let Ok(recovered) = serde_json::from_slice::<VaultPayload>(&bak_bytes) {
                    let _ = write_vault_file(path, &recovered, Backup::Rolling);
                    return Ok(recovered);
                }
            }
            Ok(VaultPayload::default())
        }
        Err(e) => Err(format!(
            "Failed to read credential vault {}: {e}",
            path.display()
        )),
    }
}

#[cfg(any(target_os = "macos", test))]
fn read_vault_file_for_mutation(path: &Path) -> Result<VaultPayload, String> {
    match read_vault_file(path) {
        Ok(v) => Ok(v),
        // Never permanently lock the user out of Settings when overwriting or deleting
        // a key on a corrupted vault that has no valid `.bak` (30.0).
        Err(e) if e.starts_with("Corrupt credential vault") => Ok(VaultPayload::default()),
        Err(e) => Err(e),
    }
}

/// What `write_vault_file` does with `.bak` (47.1.0).
#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Copy, PartialEq, Eq)]
enum Backup {
    /// Copy the previous good primary to `.bak` first: an ordinary add, where
    /// the old vault holds nothing the reader asked to be rid of.
    Rolling,
    /// Write the new payload to `.bak` too, after the primary: a delete or a
    /// replaced key. The old primary holds the key being removed, and `.bak`
    /// is read back when the primary is lost — a deleted (perhaps leaked) key
    /// would come back from it and be sent again.
    Mirror,
}

#[cfg(any(target_os = "macos", test))]
fn write_vault_file(path: &Path, payload: &VaultPayload, backup: Backup) -> Result<(), String> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create credential directory: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700));
    }
    let bak = vault_backup_path(path);
    // Preserve last known-good vault atomically in `.bak` (`0600`) before replacing `path`.
    if backup == Backup::Rolling {
        if let Ok(existing) = std::fs::read(path) {
            if serde_json::from_slice::<VaultPayload>(&existing).is_ok() {
                let _ = crate::fs_atomic::write_atomic_bytes(
                    &bak,
                    &existing,
                    &VAULT_TMP_SEQ,
                    2u64 << 40,
                    true,
                );
            }
        }
    }
    let bytes = serde_json::to_vec(payload).map_err(|e| format!("Vault serialize failed: {e}"))?;
    // Uses `store_io`'s `.pagewise-<pid>-<n>.tmp` format numbered from `2 << 40`
    // so `store_io::sweep_stale_temps` purges any crashed vault temp at launch (28.0).
    crate::fs_atomic::write_atomic_bytes(path, &bytes, &VAULT_TMP_SEQ, 2u64 << 40, true)
        .map_err(|e| format!("Failed to commit credential vault: {e}"))?;
    if backup == Backup::Mirror {
        // The same bytes, so `.bak` never holds what was just removed. If this
        // write fails, remove `.bak` instead: no backup beats a stale one.
        if crate::fs_atomic::write_atomic_bytes(&bak, &bytes, &VAULT_TMP_SEQ, 2u64 << 40, true)
            .is_err()
        {
            match std::fs::remove_file(&bak) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!("Failed to clear credential backup: {e}")),
            }
        }
    }
    Ok(())
}

#[cfg(any(target_os = "macos", test))]
fn set_file_vault_key_locked(
    dir: &Path,
    connection: &str,
    stored: &StoredKey,
) -> Result<(), String> {
    validate_connection_id(connection)?;
    let path = dir.join(VAULT_FILE_NAME);
    let mut vault = read_vault_file_for_mutation(&path)?;
    // A key that replaces another must not leave the old one in `.bak`.
    let backup = if vault.keys.contains_key(connection) || vault.origins.contains_key(connection) {
        Backup::Mirror
    } else {
        Backup::Rolling
    };
    vault.put(connection, stored);
    write_vault_file(&path, &vault, backup)
}

#[cfg(any(target_os = "macos", test))]
fn get_file_vault_entry_locked(dir: &Path, connection: &str) -> Result<Option<StoredKey>, String> {
    validate_connection_id(connection)?;
    Ok(read_vault_file(&dir.join(VAULT_FILE_NAME))?.get(connection))
}

#[cfg(any(target_os = "macos", test))]
fn delete_file_vault_key_locked(dir: &Path, connection: &str) -> Result<(), String> {
    validate_connection_id(connection)?;
    let path = dir.join(VAULT_FILE_NAME);
    let mut vault = read_vault_file_for_mutation(&path)?;
    vault.remove(connection);
    write_vault_file(&path, &vault, Backup::Mirror)
}

#[cfg(any(not(target_os = "macos"), test))]
fn read_keychain_vault() -> Result<VaultPayload, String> {
    let entry = vault_entry()?;
    // On Windows, `set_password` encodes UTF-16LE (halving CRED_MAX_CREDENTIAL_BLOB_SIZE
    // from 2,560 bytes to 1,280 ASCII chars). Read raw UTF-8 `get_secret` first and fall
    // back to legacy `get_password` for pre-v42 credentials (42.0).
    #[cfg(target_os = "windows")]
    {
        match entry.get_secret() {
            Ok(bytes) => {
                if let Ok(parsed) = serde_json::from_slice::<VaultPayload>(&bytes) {
                    return Ok(parsed);
                }
                // Legacy UTF-16LE blob written by `set_password` in <= v41.
                if bytes.len() % 2 == 0 {
                    let u16s: Vec<u16> = bytes
                        .chunks_exact(2)
                        .map(|c| u16::from_le_bytes([c[0], c[1]]))
                        .collect();
                    if let Ok(decoded) = String::from_utf16(&u16s) {
                        if let Ok(parsed) = serde_json::from_str::<VaultPayload>(&decoded) {
                            return Ok(parsed);
                        }
                    }
                }
                return Err("Corrupt credential vault: invalid JSON payload".to_string());
            }
            Err(keyring::Error::NoEntry) => return Ok(VaultPayload::default()),
            Err(e) => return Err(e.to_string()),
        }
    }
    #[cfg(not(target_os = "windows"))]
    match entry.get_password() {
        Ok(raw) => serde_json::from_str(&raw).map_err(|e| format!("Corrupt credential vault: {e}")),
        Err(keyring::Error::NoEntry) => Ok(VaultPayload::default()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(any(not(target_os = "macos"), test))]
fn write_keychain_vault(vault: &VaultPayload) -> Result<(), String> {
    let raw = serde_json::to_string(vault).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        if raw.len() > 2560 {
            return Err(format!(
                "Credential vault exceeds Windows 2560-byte limit ({} bytes); remove unused keys",
                raw.len()
            ));
        }
        return vault_entry()?
            .set_secret(raw.as_bytes())
            .map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "windows"))]
    vault_entry()?.set_password(&raw).map_err(|e| e.to_string())
}

#[cfg(any(not(target_os = "macos"), test))]
fn read_keychain_vault_for_mutation() -> Result<VaultPayload, String> {
    match read_keychain_vault() {
        Ok(v) => Ok(v),
        Err(e) if e.starts_with("Corrupt credential vault") => Ok(VaultPayload::default()),
        Err(e) => Err(e),
    }
}

#[cfg(any(not(target_os = "macos"), test))]
fn set_keychain_key_locked(connection: &str, stored: &StoredKey) -> Result<(), String> {
    validate_connection_id(connection)?;
    let mut vault = read_keychain_vault_for_mutation()?;
    vault.put(connection, stored);
    write_keychain_vault(&vault)
}

#[cfg(any(not(target_os = "macos"), test))]
fn get_keychain_entry_locked(connection: &str) -> Result<Option<StoredKey>, String> {
    validate_connection_id(connection)?;
    Ok(read_keychain_vault()?.get(connection))
}

#[cfg(any(not(target_os = "macos"), test))]
fn delete_keychain_key_locked(connection: &str) -> Result<(), String> {
    validate_connection_id(connection)?;
    let mut vault = read_keychain_vault_for_mutation()?;
    vault.remove(connection);
    write_keychain_vault(&vault)
}

#[cfg(target_os = "macos")]
fn app_vault_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("No app data directory: {e}"))
}

/// Connection id → its stored key (or none), as read this session. Always
/// accessed under `VAULT_LOCK` so concurrent reads, writes, and deletes can
/// never resurrect a deleted key (40.0).
type SessionKeys = std::collections::HashMap<String, Option<StoredKey>>;

static SESSION_KEYS: LazyLock<Mutex<SessionKeys>> =
    LazyLock::new(|| Mutex::new(std::collections::HashMap::new()));

fn session_keys() -> std::sync::MutexGuard<'static, SessionKeys> {
    SESSION_KEYS.lock().unwrap_or_else(|p| p.into_inner())
}

fn read_stored_locked(app: &AppHandle, connection: &str) -> Result<Option<StoredKey>, String> {
    validate_connection_id(connection)?;
    if let Some(entry) = session_keys().get(connection) {
        return Ok(entry.clone());
    }
    #[cfg(target_os = "macos")]
    let entry = get_file_vault_entry_locked(&app_vault_dir(app)?, connection)?;
    #[cfg(not(target_os = "macos"))]
    let entry = {
        let _ = app;
        get_keychain_entry_locked(connection)?
    };
    session_keys().insert(connection.to_string(), entry.clone());
    Ok(entry)
}

fn write_stored_locked(app: &AppHandle, connection: &str, stored: StoredKey) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    set_file_vault_key_locked(&app_vault_dir(app)?, connection, &stored)?;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        set_keychain_key_locked(connection, &stored)?;
    }
    session_keys().insert(connection.to_string(), Some(stored));
    Ok(())
}

fn delete_stored_locked(app: &AppHandle, connection: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    delete_file_vault_key_locked(&app_vault_dir(app)?, connection)?;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        delete_keychain_key_locked(connection)?;
    }
    session_keys().insert(connection.to_string(), None);
    Ok(())
}

/// The stored key and its bound origin for `connection`, for `model_proxy`
/// only — blocking; never a command.
pub(crate) fn stored_key(app: &AppHandle, connection: &str) -> Result<Option<StoredKey>, String> {
    let _guard = lock_vault();
    read_stored_locked(app, connection)
}

// Credential access runs off the main thread so disk fsync (macOS) or a Secret
// Service DBus round-trip (Linux) never freezes the window.

/// Store `key` for `connection`, bound to the origin of `base_url` — every
/// call rebinds it. Errors when the OS store refuses (the webview then keeps
/// the key for this session only).
#[tauri::command]
pub async fn set_api_key(
    app: AppHandle,
    connection: String,
    key: String,
    base_url: String,
) -> Result<(), String> {
    let stored = prepare_key(&connection, &key, &base_url)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_vault();
        write_stored_locked(&app, &connection, stored)
    })
    .await
    .map_err(|e| format!("keychain task failed: {e}"))?
}

/// Whether a key is stored for `connection` — all the webview learns about it.
#[tauri::command]
pub async fn has_api_key(app: AppHandle, connection: String) -> Result<bool, String> {
    validate_connection_id(&connection)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_vault();
        read_stored_locked(&app, &connection).map(|entry| entry.is_some())
    })
    .await
    .map_err(|e| format!("keychain task failed: {e}"))?
}

#[tauri::command]
pub async fn delete_api_key(app: AppHandle, connection: String) -> Result<(), String> {
    validate_connection_id(&connection)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_vault();
        delete_stored_locked(&app, &connection)
    })
    .await
    .map_err(|e| format!("keychain task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "c_abcd1234";
    const B: &str = "c_zz99";

    fn keychain_unavailable(err: &str) -> bool {
        err.contains("org.freedesktop.secrets") || err.contains("No default store")
    }

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("pagewise-vault-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn set_file(dir: &Path, connection: &str, key: &str, base_url: &str) -> Result<(), String> {
        let stored = prepare_key(connection, key, base_url)?;
        let _guard = lock_vault();
        set_file_vault_key_locked(dir, connection, &stored)
    }

    fn get_file(dir: &Path, connection: &str) -> Option<StoredKey> {
        let _guard = lock_vault();
        get_file_vault_entry_locked(dir, connection).unwrap()
    }

    fn delete_file(dir: &Path, connection: &str) -> Result<(), String> {
        let _guard = lock_vault();
        delete_file_vault_key_locked(dir, connection)
    }

    #[test]
    fn only_connection_ids_name_a_key_slot() {
        for ok in ["c_abcd", "c_0000", "c_abcdefgh12345678", "c_a1b2c3"] {
            assert!(validate_connection_id(ok).is_ok(), "{ok}");
        }
        for bad in [
            "",
            "c_",
            "c_abc",
            "c_abcdefgh123456789",
            "C_abcd",
            "c_ABCD",
            "c_ab-d",
            "c_ab_d",
            "c_abcd ",
            " c_abcd",
            "c_abcd\n",
            "c_ábcd",
            "d_abcd",
            "openai",
            "deepseek",
            "openrouter",
            "ollama",
            "custom",
            "../c_abcd",
        ] {
            assert!(validate_connection_id(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_key_needs_a_base_url_and_is_bound_to_its_origin() {
        let stored = prepare_key(A, " sk-1 ", "https://API.OpenAI.com/v1").unwrap();
        assert_eq!(
            stored,
            StoredKey {
                key: "sk-1".into(),
                origin: "https://api.openai.com:443".into()
            }
        );
        assert_eq!(
            prepare_key(A, "sk-1", "http://[::1]:11434/v1")
                .unwrap()
                .origin,
            "http://[::1]:11434"
        );
        assert!(prepare_key(A, "sk-1", "").is_err());
        assert!(prepare_key(A, "sk-1", "   ").is_err());
        assert!(prepare_key(A, "sk-1", "ftp://x.example/").is_err());
        assert!(prepare_key(A, "sk-1", "not a url").is_err());
        assert!(prepare_key(A, STORED_KEY_PLACEHOLDER, "https://x.example").is_err());
        assert!(prepare_key(A, "  ", "https://x.example").is_err());
        assert!(prepare_key(A, "sk 1", "https://x.example").is_err());
        assert!(prepare_key(A, &"k".repeat(MAX_API_KEY_BYTES + 1), "https://x.example").is_err());
        assert!(prepare_key("openai", "sk-1", "https://api.openai.com/v1").is_err());
    }

    #[test]
    fn file_vault_roundtrip_rebinds_on_every_save_and_deletes() {
        let dir = temp_dir("roundtrip");
        assert_eq!(get_file(&dir, A), None);

        set_file(&dir, A, "sk-one", "https://api.deepseek.com").unwrap();
        assert_eq!(
            get_file(&dir, A),
            Some(StoredKey {
                key: "sk-one".into(),
                origin: "https://api.deepseek.com:443".into()
            })
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.join(VAULT_FILE_NAME))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(
                mode, 0o600,
                "vault file must be owner-only 0600, got {mode:o}"
            );
        }

        // Saving again — same key, another base URL — rebinds the origin.
        set_file(&dir, A, "sk-one", "http://10.0.0.2:9000/v1").unwrap();
        assert_eq!(get_file(&dir, A).unwrap().origin, "http://10.0.0.2:9000");

        // Slots are independent.
        set_file(&dir, B, "sk-two", "https://openrouter.ai/api/v1").unwrap();
        assert_eq!(get_file(&dir, A).unwrap().key, "sk-one");
        assert_eq!(get_file(&dir, B).unwrap().key, "sk-two");

        delete_file(&dir, A).unwrap();
        assert_eq!(get_file(&dir, A), None);
        assert_eq!(get_file(&dir, B).unwrap().key, "sk-two");

        // Invalid ids are refused by every operation.
        assert!(set_file(&dir, "custom", "sk", "https://x.example").is_err());
        assert!(delete_file(&dir, "custom").is_err());
        let _guard = lock_vault();
        assert!(get_file_vault_entry_locked(&dir, "openai").is_err());
        drop(_guard);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pre_v45_provider_entries_are_never_read_and_dropped_on_write() {
        let dir = temp_dir("old");
        std::fs::create_dir_all(&dir).unwrap();
        let old = r#"{"keys":{"openai":"sk-old","custom":"sk-c","c_abcd":"sk-unbound"},"migrated":["openai"],"origins":{"custom":"http://x.example"}}"#;
        std::fs::write(dir.join(VAULT_FILE_NAME), old).unwrap();
        // A key without a bound origin is not a key.
        assert_eq!(get_file(&dir, "c_abcd"), None);

        set_file(&dir, A, "sk-new", "https://api.openai.com/v1").unwrap();
        let raw = std::fs::read_to_string(dir.join(VAULT_FILE_NAME)).unwrap();
        let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["keys"].as_object().unwrap().len(), 1, "{raw}");
        assert_eq!(v["origins"].as_object().unwrap().len(), 1, "{raw}");
        assert!(v.get("migrated").is_none());
        assert!(!raw.contains("sk-old") && !raw.contains("sk-unbound"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn vault_file_is_not_reachable_through_store_commands() {
        assert!(crate::store_io::store_file_name(VAULT_FILE_NAME).is_none());
    }

    #[test]
    fn keyring_roundtrip() {
        let connection = "c_test0keyring";
        let stored = prepare_key(
            connection,
            &format!("test-key-{}", std::process::id()),
            "https://api.example.com/v1",
        )
        .unwrap();
        let _guard = lock_vault();
        match set_keychain_key_locked(connection, &stored) {
            Ok(()) => {}
            Err(e) if keychain_unavailable(&e) => {
                eprintln!("skipping keyring roundtrip: no OS keychain here ({e})");
                return;
            }
            Err(e) => panic!("set: {e}"),
        }
        let got = get_keychain_entry_locked(connection).expect("get");
        assert_eq!(got, Some(stored), "keychain roundtrip failed");
        delete_keychain_key_locked(connection).expect("delete");
        assert_eq!(get_keychain_entry_locked(connection).expect("get"), None);
    }

    #[test]
    fn only_a_missing_secret_service_counts_as_unavailable() {
        assert!(keychain_unavailable(
            "Platform secure storage failure: DBus error: The name \
             org.freedesktop.secrets was not provided by any .service files"
        ));
        assert!(!keychain_unavailable(
            "Platform secure storage failure: access denied"
        ));
        assert!(!keychain_unavailable("No entry found"));
    }

    #[test]
    fn recovers_corrupt_vault_from_backup_and_never_locks_out_mutations() {
        let dir = temp_dir("heal");
        let vault_path = dir.join(VAULT_FILE_NAME);
        let bak_path = vault_backup_path(&vault_path);

        set_file(&dir, A, "sk-first", "https://api.openai.com/v1").expect("set first");
        set_file(&dir, B, "sk-second", "https://api.deepseek.com")
            .expect("set second (writes .bak)");
        assert!(bak_path.exists(), "expected rolling .bak file");

        // Corrupt the primary vault file: read_vault_file recovers from `.bak` (`sk-first`).
        std::fs::write(&vault_path, b"{truncated").unwrap();
        assert_eq!(get_file(&dir, A).unwrap().key, "sk-first");

        // Corrupt BOTH primary and `.bak`: set and delete self-heal instead of
        // permanently locking the user out of Settings.
        std::fs::write(&vault_path, b"{broken-1").unwrap();
        std::fs::write(&bak_path, b"{broken-2").unwrap();
        set_file(&dir, "c_fresh", "sk-fresh", "https://x.example").expect("self-heal set");
        assert_eq!(get_file(&dir, "c_fresh").unwrap().key, "sk-fresh");
        delete_file(&dir, "c_fresh").expect("self-heal delete");

        let _ = std::fs::remove_dir_all(&dir);
    }

    fn bak_text(dir: &Path) -> String {
        std::fs::read_to_string(vault_backup_path(&dir.join(VAULT_FILE_NAME))).unwrap_or_default()
    }

    #[test]
    fn a_deleted_key_is_not_left_in_the_backup_or_revived_from_it() {
        let dir = temp_dir("bak-delete");
        let vault_path = dir.join(VAULT_FILE_NAME);
        set_file(&dir, A, "sk-LEAKED", "https://api.openai.com/v1").unwrap();
        set_file(&dir, B, "sk-keep", "https://api.deepseek.com").unwrap();
        delete_file(&dir, A).unwrap();
        assert!(!bak_text(&dir).contains("sk-LEAKED"), "{}", bak_text(&dir));
        assert!(
            bak_text(&dir).contains("sk-keep"),
            "the backup still backs up"
        );

        // The primary lost: what comes back is the vault after the delete.
        std::fs::remove_file(&vault_path).unwrap();
        assert_eq!(get_file(&dir, A), None);
        assert_eq!(get_file(&dir, B).unwrap().key, "sk-keep");
        // And corrupted.
        std::fs::write(&vault_path, b"{trunc").unwrap();
        assert_eq!(get_file(&dir, A), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_replaced_key_is_not_left_in_the_backup() {
        let dir = temp_dir("bak-replace");
        let vault_path = dir.join(VAULT_FILE_NAME);
        set_file(&dir, A, "sk-OLD", "https://api.openai.com/v1").unwrap();
        set_file(&dir, B, "sk-other", "https://api.deepseek.com").unwrap();
        set_file(&dir, A, "sk-new", "https://api.openai.com/v1").unwrap();
        assert!(!bak_text(&dir).contains("sk-OLD"), "{}", bak_text(&dir));
        std::fs::remove_file(&vault_path).unwrap();
        assert_eq!(get_file(&dir, A).unwrap().key, "sk-new");
        assert_eq!(get_file(&dir, B).unwrap().key, "sk-other");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_ordinary_add_keeps_the_previous_vault_as_its_backup() {
        let dir = temp_dir("bak-add");
        let vault_path = dir.join(VAULT_FILE_NAME);
        set_file(&dir, A, "sk-first", "https://api.openai.com/v1").unwrap();
        set_file(&dir, B, "sk-second", "https://api.deepseek.com").unwrap();
        // `.bak` is the vault before the add: a corrupt write of the new one
        // still leaves the earlier keys.
        assert!(bak_text(&dir).contains("sk-first"));
        assert!(!bak_text(&dir).contains("sk-second"));
        std::fs::write(&vault_path, b"{trunc").unwrap();
        assert_eq!(get_file(&dir, A).unwrap().key, "sk-first");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_backup_from_before_the_upgrade_loses_the_keys_deleted_since() {
        let dir = temp_dir("bak-upgrade");
        let vault_path = dir.join(VAULT_FILE_NAME);
        set_file(&dir, A, "sk-DELETED", "https://api.openai.com/v1").unwrap();
        let old = std::fs::read(&vault_path).unwrap();
        delete_file(&dir, A).unwrap();
        set_file(&dir, B, "sk-keep", "https://api.deepseek.com").unwrap();
        // What an older version left: the vault as it was before the delete.
        std::fs::write(vault_backup_path(&vault_path), old).unwrap();
        assert_eq!(get_file(&dir, B).unwrap().key, "sk-keep");
        assert!(!bak_text(&dir).contains("sk-DELETED"), "{}", bak_text(&dir));
        assert!(bak_text(&dir).contains("sk-keep"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_backup_with_a_key_bound_to_another_address_is_written_again() {
        let dir = temp_dir("bak-origin");
        let vault_path = dir.join(VAULT_FILE_NAME);
        set_file(&dir, A, "sk-same", "https://old.example.com/v1").unwrap();
        let old = std::fs::read(&vault_path).unwrap();
        set_file(&dir, A, "sk-same", "https://new.example.com/v1").unwrap();
        std::fs::write(vault_backup_path(&vault_path), old).unwrap();
        assert!(get_file(&dir, A).is_some());
        assert!(!bak_text(&dir).contains("old.example.com"));
        assert!(bak_text(&dir).contains("new.example.com"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
