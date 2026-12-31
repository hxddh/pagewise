//! Where the file a record was written on is now (59.0): there, renamed, gone, or another one.
//!
//! The marks, the record, the conversation and the reading place of a document are kept under its path, and
//! follow its content to a new one only when the file is gone from the old. That was asked with
//! `check_recent_paths`, which answers for the 256 documents with a grant: past those it says "denied" of a file
//! that is gone as of one that is there, and to a file system that takes `report.pdf` for `Report.pdf` a document
//! renamed by letter case is still where it was. Both opened empty.
//!
//! The answer says whether a file exists, so it is given only for documents the reader once opened here: Rust
//! keeps its own list of them, `LIST_FILE`, which no store command can name. It grants nothing. The first
//! start of 59 fills it with the paths the stores hold, once; what the web view writes to them later is never read.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use tauri::{AppHandle, Manager};

use crate::grants::{for_front_end, AllowedPaths};

/// Not `.json`: see `store_io::store_file_name`.
const LIST_FILE: &str = "known-documents.list";
/// The stores that keep a document's own things under its path.
const STORES: [&str; 6] = [
    "marks.json",
    "findings.json",
    "pagewise-v3-chats.json",
    "drafts.json",
    "reader-context.json",
    "recent.json",
];

/// Every document the reader opened, as the front end names it; `None` until the list was read.
static KNOWN: LazyLock<Mutex<Option<HashSet<String>>>> = LazyLock::new(Mutex::default);

fn known() -> std::sync::MutexGuard<'static, Option<HashSet<String>>> {
    KNOWN.lock().unwrap_or_else(|p| p.into_inner())
}

/// The paths a store holds: its `path` fields, and the keys of the conversations' index.
fn paths_in(value: &serde_json::Value, into: &mut HashSet<String>) {
    use serde_json::Value;
    match value {
        Value::Array(items) => items.iter().for_each(|v| paths_in(v, into)),
        Value::Object(map) => {
            for (key, v) in map {
                match v {
                    Value::String(path) if key == "path" => {
                        into.insert(path.clone());
                    }
                    _ => paths_in(v, into),
                }
                if v.get("sidecar").is_some() || v.is_array() && Path::new(key).is_absolute() {
                    into.insert(key.clone());
                }
            }
        }
        _ => {}
    }
}

/// The list in `dir`, or, when there is none, what the stores hold. An error leaves the list as it is on disk.
fn read_list(dir: &Path) -> std::io::Result<(HashSet<String>, bool)> {
    let there = match std::fs::read(dir.join(LIST_FILE)) {
        Ok(bytes) => serde_json::from_slice(&bytes).ok(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    if let Some(list) = there {
        return Ok((list, false));
    }
    let mut list = HashSet::new();
    for name in STORES {
        let stored = std::fs::read(dir.join(name))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
        if let Some(value) = stored {
            paths_in(&value, &mut list);
        }
    }
    Ok((list, true))
}

/// Add `paths` to the list, written only when that changes it. Read first: one that cannot be is tried next time.
fn note_in(dir: &Path, held: &mut Option<HashSet<String>>, paths: &[PathBuf]) {
    let mut changed = false;
    if held.is_none() {
        let Ok((list, fresh)) = read_list(dir) else {
            return;
        };
        *held = Some(list);
        changed = fresh;
    }
    let Some(list) = held.as_mut() else { return };
    for path in paths {
        changed |= list.insert(for_front_end(path));
    }
    if changed {
        if let Ok(json) = serde_json::to_vec(&*list) {
            let _ = crate::store_io::write_atomic(&dir.join(LIST_FILE), &json);
        }
    }
}

/// Documents the reader opened, now or in an earlier session.
pub fn note(app: &AppHandle, paths: &[PathBuf]) {
    if let Ok(dir) = app.path().app_data_dir() {
        note_in(&dir, &mut known(), paths);
    }
}

/// One file under two spellings: renamed by letter case, on a disk that does not tell them apart. Two names of one
/// file elsewhere (a hard link) are two files to the reader, and the original keeps its record.
fn respelled(old: &Path, now: &Path) -> bool {
    let fold = |p: &Path| for_front_end(p).to_lowercase();
    if old == now || fold(old) != fold(now) {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let id = |p: &Path| std::fs::metadata(p).map(|m| (m.dev(), m.ino())).ok();
        id(old).is_some() && id(old) == id(now)
    }
    #[cfg(not(unix))]
    {
        let real = |p: &Path| std::fs::canonicalize(p).ok();
        real(old).is_some() && real(old) == real(now)
    }
}

/// `renamed`: it is the file open as `now`. `gone`: not there (moved, deleted, its drive away). `other`: there,
/// with other content than `identity`. Else `there`: also when it cannot be read, and is taken for what it was.
fn state_of(old: &Path, now: Option<&Path>, identity: Option<&str>) -> &'static str {
    match std::fs::metadata(old) {
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => return "there",
        Err(_) => return "gone",
        Ok(meta) if !meta.is_file() => return "gone",
        Ok(_) => {}
    }
    if now.is_some_and(|now| respelled(old, now)) {
        return "renamed";
    }
    let Some(identity) = identity else {
        return "there";
    };
    let read = || {
        let file = std::fs::File::open(old).ok()?;
        let len = file.metadata().ok()?.len();
        if len > crate::doc_check::MAX_DOCUMENT_BYTES {
            return Some(String::new());
        }
        crate::doc_check::content_identity(file, len).ok()
    };
    match read() {
        Some(is) if is != identity => "other",
        _ => "there",
    }
}

/// What became of the file at `path`, for a record found under it while `opened_as` is open. `unknown` for a
/// path the reader never opened, whatever is there.
#[tauri::command]
pub async fn record_file_cmd(
    path: String,
    opened_as: Option<String>,
    identity: Option<String>,
    app: AppHandle,
) -> Result<&'static str, String> {
    tauri::async_runtime::spawn_blocking(move || {
        note(&app, &[]);
        if !known().as_ref().is_some_and(|list| list.contains(&path)) {
            return "unknown";
        }
        // Compared with an open document only: two paths of the caller's choice are not.
        let now = opened_as.map(PathBuf::from).filter(|p| {
            std::fs::canonicalize(p)
                .is_ok_and(|canon| app.state::<AllowedPaths>().can_read(&canon) == Ok(true))
        });
        state_of(Path::new(&path), now.as_deref(), identity.as_deref())
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("pagewise-known-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// The table the tests' file system answers by too. A disk that takes two spellings for one file is made of one
    /// file with both names; two files that differ by letter case need a disk that tells them apart.
    #[cfg(unix)]
    #[test]
    fn says_what_became_of_a_file_as_the_shared_table_does() {
        let table: serde_json::Value =
            serde_json::from_str(include_str!("../store-rules.json")).unwrap();
        for case in table["files"].as_array().unwrap() {
            let dir = scratch("state");
            let one_name = dir.join("A").exists() || {
                std::fs::write(dir.join("a"), b"").unwrap();
                dir.join("A").exists()
            };
            let at = |key: &str| case[key].as_str().map(|name| dir.join(name));
            let files = case["files"].as_object().unwrap();
            let ignores_case = case["ignoresCase"] == true;
            if one_name && !ignores_case && files.contains_key("Report.pdf") {
                continue;
            }
            for (name, content) in files {
                std::fs::write(dir.join(name), content.as_str().unwrap()).unwrap();
                if ignores_case && !one_name {
                    std::fs::hard_link(dir.join(name), at("old").unwrap()).unwrap();
                }
            }
            let identity = case["content"].as_str().map(|content| {
                let bytes = content.as_bytes();
                crate::doc_check::content_identity(bytes, bytes.len() as u64).unwrap()
            });
            let says = state_of(
                &at("old").unwrap(),
                at("now").as_deref(),
                identity.as_deref(),
            );
            assert_eq!(says, case["says"].as_str().unwrap(), "{}", case["why"]);
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn a_folder_with_its_name_is_not_the_file_and_a_hard_link_is_not_a_rename() {
        let dir = scratch("folder");
        std::fs::create_dir(dir.join("report.pdf")).unwrap();
        assert_eq!(state_of(&dir.join("report.pdf"), None, None), "gone");
        let (old, linked) = (dir.join("old.pdf"), dir.join("linked.pdf"));
        std::fs::write(&old, b"one").unwrap();
        std::fs::hard_link(&old, &linked).unwrap();
        assert_eq!(state_of(&old, Some(&linked), None), "there");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn knows_what_the_stores_hold_once_and_then_only_what_was_opened() {
        let dir = scratch("list");
        let put = |name: &str, text: &str| std::fs::write(dir.join(name), text).unwrap();
        put(
            "marks.json",
            r#"{"marks":{"version":2,"docs":[{"path":"/w/a.pdf","marks":[]}]}}"#,
        );
        put(
            "pagewise-v3-chats.json",
            r#"{"/w/b.pdf":{"sidecar":"0000-1111"},"/w/old.pdf":[],"pagewise:identity-index":{"fnv":"/w/c.pdf"}}"#,
        );
        put("drafts.json", "{ damaged");
        let mut held = None;
        note_in(&dir, &mut held, &[PathBuf::from("/w/new.pdf")]);
        let mut got: Vec<_> = held.clone().unwrap().into_iter().collect();
        got.sort();
        assert_eq!(got, ["/w/a.pdf", "/w/b.pdf", "/w/new.pdf", "/w/old.pdf"]);
        // Written into a store later: not taken from there.
        put(
            "marks.json",
            r#"{"marks":{"docs":[{"path":"/home/me/.ssh/id_rsa"}]}}"#,
        );
        let mut again = None;
        note_in(&dir, &mut again, &[]);
        assert_eq!(again, held);
        // There and not readable: left alone, and nothing is known yet.
        std::fs::remove_file(dir.join(LIST_FILE)).unwrap();
        std::fs::create_dir(dir.join(LIST_FILE)).unwrap();
        let mut none = None;
        note_in(&dir, &mut none, &[PathBuf::from("/w/new.pdf")]);
        assert_eq!(none, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn its_list_is_not_a_store_name() {
        assert!(crate::store_io::store_file_name(LIST_FILE).is_none());
    }
}
