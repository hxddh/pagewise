//! Where the file a record was written on is now (59.0): there, renamed, gone, away with its drive, or another one.
//!
//! The marks, the record, the conversation and the reading place of a document are kept under its path, and
//! follow its content to a new one only when the file is gone from the old. That was asked with
//! `check_recent_paths`, which answers for the 256 documents with a grant: past those it says "denied" of a file
//! that is gone as of one that is there, and to a file system that takes `report.pdf` for `Report.pdf` a document
//! renamed by letter case is still where it was. Both opened empty.
//!
//! The answer says whether a file exists, so it is given only for documents the reader once opened here: Rust
//! keeps its own list of them, `LIST_FILE`, which no store command can name. It grants nothing. The first
//! start of 59 fills it with the paths the stores hold, once. Later starts only take from it: a document no store
//! holds anything for, taken off the recent list for one, is not remembered here either.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use tauri::{AppHandle, Manager};

use crate::grants::{for_front_end, AllowedPaths};

/// Not `.json`: see `store_io::store_file_name`.
const LIST_FILE: &str = "known-documents.list";
/// The stores that keep a document's own things under its path.
const STORES: [&str; 8] = [
    "marks.json",
    "findings.json",
    "pagewise-v3-chats.json",
    "drafts.json",
    "reader-context.json",
    "recent.json",
    "index-cache.json",
    "section-maps.json",
];

#[derive(Default)]
struct Known {
    /// Every document the reader opened, as the front end names it; `None` until the list was read.
    list: Option<HashSet<String>>,
    /// The list is not on disk as it is here: a write that failed is tried again by the next call.
    unsaved: bool,
}

static KNOWN: LazyLock<Mutex<Known>> = LazyLock::new(Mutex::default);

fn known() -> std::sync::MutexGuard<'static, Known> {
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

/// The paths the stores in `dir` hold, and whether all of them could be read.
fn held_in_stores(dir: &Path) -> (HashSet<String>, bool) {
    let (mut held, mut all) = (HashSet::new(), true);
    for name in STORES {
        match std::fs::read(dir.join(name)) {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(value) => paths_in(&value, &mut held),
                Err(_) => all = false,
            },
            Err(e) => all &= e.kind() == std::io::ErrorKind::NotFound,
        }
    }
    (held, all)
}

/// The list in `dir`, less what no store holds any more, or, when there is none, what the stores hold; and whether
/// that is not what the file says. An error leaves the list as it is on disk.
fn read_list(dir: &Path) -> std::io::Result<(HashSet<String>, bool)> {
    let there: Option<HashSet<String>> = match std::fs::read(dir.join(LIST_FILE)) {
        Ok(bytes) => serde_json::from_slice(&bytes).ok(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    let (held, all) = held_in_stores(dir);
    let Some(mut list) = there else {
        return Ok((held, true));
    };
    let before = list.len();
    // What a store that cannot be read holds is not known.
    list.retain(|path| !all || held.contains(path));
    let changed = list.len() != before;
    Ok((list, changed))
}

/// Add `paths` to the list, written only when that changes it or the last write failed. Read first: one that cannot
/// be is tried next time.
fn note_in(dir: &Path, known: &mut Known, paths: &[PathBuf]) {
    if known.list.is_none() {
        let Ok((list, fresh)) = read_list(dir) else {
            return;
        };
        known.list = Some(list);
        known.unsaved = fresh;
    }
    let Some(list) = known.list.as_mut() else {
        return;
    };
    for path in paths {
        known.unsaved |= list.insert(for_front_end(path));
    }
    if known.unsaved {
        known.unsaved = !serde_json::to_vec(&*list)
            .is_ok_and(|json| crate::store_io::write_atomic(&dir.join(LIST_FILE), &json).is_ok());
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

/// The folder of the drive, share or cloud `path` is on: where systems put those that come and go, or on Windows the
/// root of its letter or share. `None` for a path on the disk the system is on, where that can be told.
fn drive_of(path: &Path) -> Option<PathBuf> {
    use std::path::Component;
    let parts: Vec<Component> = path.components().collect();
    let names: Vec<&str> = parts
        .iter()
        .map(|c| c.as_os_str().to_str().unwrap_or(""))
        .collect();
    let depth = match names.as_slice() {
        [_, "Volumes" | "mnt" | "net", ..] => 3,
        [_, "media", ..] => 4,
        [_, "run", "media", ..] => 5,
        _ if matches!(parts.first(), Some(Component::Prefix(_))) => 2,
        // Where macOS has OneDrive, Google Drive and the like.
        _ => {
            names
                .windows(2)
                .position(|w| w == ["Library", "CloudStorage"])?
                + 3
        }
    };
    Some(parts.iter().take(depth.min(parts.len() - 1)).collect())
}

/// Whether `old`, which is not there, is on a drive that is not there either (60.0). Not so when `now` is the same
/// place on a drive under another name ("USB 1", F: for E:): that is the file.
fn drive_away(old: &Path, now: Option<&Path>) -> bool {
    let Some(drive) = drive_of(old).filter(|drive| !drive.exists()) else {
        return false;
    };
    let there = now.and_then(|now| now.strip_prefix(drive_of(now)?).ok());
    there.is_none() || there != old.strip_prefix(drive).ok()
}

/// `renamed`: it is the file open as `now`. `gone`: not there (moved, deleted). `away`: its drive is not there, or does
/// not answer. `other`: there, with other content than `identity`. Else `there`: also when it cannot be read, and is
/// taken for what it was.
fn state_of(old: &Path, now: Option<&Path>, identity: Option<&str>) -> &'static str {
    use std::io::ErrorKind;
    match std::fs::metadata(old) {
        Err(e) if e.kind() == ErrorKind::PermissionDenied => return "there",
        Err(e) if !matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
            return "away"
        }
        Err(_) if drive_away(old, now) => return "away",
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
        if !known()
            .list
            .as_ref()
            .is_some_and(|list| list.contains(&path))
        {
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

/// What a store holds text of: a path, and the content it was read from.
#[derive(serde::Deserialize)]
pub struct Held {
    path: String,
    identity: Option<String>,
}

/// Whether only the name of a file is on this disk, and reading it would bring it here from iCloud or OneDrive.
fn is_elsewhere(file: &std::fs::Metadata) -> bool {
    #[cfg(target_os = "macos")]
    {
        // SF_DATALESS.
        std::os::macos::fs::MetadataExt::st_flags(file) & 0x4000_0000 != 0
    }
    #[cfg(windows)]
    {
        // FILE_ATTRIBUTE_ RECALL_ON_DATA_ACCESS, RECALL_ON_OPEN and OFFLINE.
        std::os::windows::fs::MetadataExt::file_attributes(file) & 0x0044_1000 != 0
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = file;
        false
    }
}

/// Whether the file at `path` is an encrypted PDF; `None` when it cannot be read, or has other content than `identity`.
/// Nor is it said of one that is not on this disk (60.0): asking once of every document would download them all.
fn encryption_of(path: &Path, identity: Option<&str>) -> Option<bool> {
    use crate::doc_check;
    if is_elsewhere(&std::fs::metadata(path).ok()?) {
        return None;
    }
    let kind = doc_check::check_document(path).ok()?;
    let file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let (is, markers) = doc_check::content_identity_and_markers(file, len).ok()?;
    (identity.is_none_or(|identity| identity == is))
        .then_some(markers.encrypted && kind == doc_check::DocumentKind::Pdf)
}

/// Which of `files` are encrypted PDFs, for text of them an earlier version wrote. `None` too for a path the reader
/// never opened. Each file is read whole, one after the other: asked once, when the app is idle.
#[tauri::command]
pub async fn encrypted_files_cmd(
    files: Vec<Held>,
    app: AppHandle,
) -> Result<Vec<Option<bool>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        note(&app, &[]);
        let list = known().list.clone().unwrap_or_default();
        let say = |f: &Held| {
            list.contains(&f.path)
                .then(|| encryption_of(Path::new(&f.path), f.identity.as_deref()))
                .flatten()
        };
        files.iter().map(say).collect()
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

    #[cfg(windows)]
    #[test]
    fn a_drive_that_is_not_there_is_away_and_a_folder_that_was_renamed_is_not() {
        let dir = scratch("away");
        let free = (b'D'..=b'Z')
            .map(|c| format!("{}:\\", c as char))
            .find(|root| !Path::new(root).exists())
            .unwrap();
        let old = Path::new(&free).join("w").join("report.pdf");
        assert_eq!(state_of(&old, Some(&dir.join("report.pdf")), None), "away");
        assert_eq!(
            state_of(&old, Some(Path::new(r"C:\w\report.pdf")), None),
            "gone"
        );
        assert_eq!(
            state_of(&dir.join("before").join("report.pdf"), None, None),
            "gone"
        );
        let _ = std::fs::remove_dir_all(&dir);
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
        // A path from its root on: on Windows, with its drive.
        let old = if cfg!(windows) {
            "C:/w/old.pdf"
        } else {
            "/w/old.pdf"
        };
        put(
            "pagewise-v3-chats.json",
            &r#"{"/w/b.pdf":{"sidecar":"0000-1111"},"OLD":[],"pagewise:identity-index":{"fnv":"/w/c.pdf"}}"#
                .replace("OLD", old),
        );
        put("drafts.json", "{ damaged");
        let mut held = Known::default();
        note_in(&dir, &mut held, &[PathBuf::from("/w/new.pdf")]);
        let mut got: Vec<_> = held.list.clone().unwrap().into_iter().collect();
        got.sort();
        assert_eq!(got, ["/w/a.pdf", "/w/b.pdf", "/w/new.pdf", old]);
        // The next start, with a store that cannot be read: nothing is taken for gone.
        let mut unread = Known::default();
        note_in(&dir, &mut unread, &[]);
        assert_eq!(unread.list, held.list);
        put("drafts.json", "{}");
        // Written into a store later: not taken from there.
        put(
            "marks.json",
            r#"{"marks":{"docs":[{"path":"/home/me/.ssh/id_rsa"}]}}"#,
        );
        let mut again = Known::default();
        note_in(&dir, &mut again, &[]);
        let again = again.list.unwrap();
        assert!(again.contains("/w/b.pdf") && !again.contains("/home/me/.ssh/id_rsa"));
        // There and not readable: left alone, and nothing is known yet.
        std::fs::remove_file(dir.join(LIST_FILE)).unwrap();
        std::fs::create_dir(dir.join(LIST_FILE)).unwrap();
        let mut none = Known::default();
        note_in(&dir, &mut none, &[PathBuf::from("/w/new.pdf")]);
        assert_eq!(none.list, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_list_that_could_not_be_written_is_written_by_the_next_call() {
        let dir = scratch("retry");
        let list = dir.join(LIST_FILE);
        let mut held = Known::default();
        note_in(&dir, &mut held, &[PathBuf::from("/w/a.pdf")]);
        std::fs::remove_file(&list).unwrap();
        std::fs::create_dir(&list).unwrap();
        note_in(&dir, &mut held, &[PathBuf::from("/w/b.pdf")]);
        assert!(held.unsaved && held.list.as_ref().unwrap().contains("/w/b.pdf"));
        std::fs::remove_dir(&list).unwrap();
        note_in(&dir, &mut held, &[]);
        assert!(!held.unsaved && std::fs::read_to_string(&list).unwrap().contains("/w/b.pdf"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_document_taken_off_the_recent_list_is_forgotten_at_the_next_start_unless_it_has_a_record()
    {
        let dir = scratch("prune");
        let put = |name: &str, text: &str| std::fs::write(dir.join(name), text).unwrap();
        let start = || {
            let mut held = Known::default();
            note_in(&dir, &mut held, &[]);
            let mut paths: Vec<_> = held.list.unwrap().into_iter().collect();
            paths.sort();
            paths
        };
        put(
            "recent.json",
            r#"{"files":[{"path":"/w/a.pdf"},{"path":"/w/b.pdf"}],"places":[{"path":"/w/a.pdf"}]}"#,
        );
        put(
            "marks.json",
            r#"{"marks":{"docs":[{"path":"/w/b.pdf","marks":[]}]}}"#,
        );
        assert_eq!(start(), ["/w/a.pdf", "/w/b.pdf"]);
        put("recent.json", r#"{"files":[],"places":[]}"#);
        assert_eq!(start(), ["/w/b.pdf"]);
        let on_disk = std::fs::read_to_string(dir.join(LIST_FILE)).unwrap();
        assert_eq!(on_disk, r#"["/w/b.pdf"]"#);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tells_an_encrypted_pdf_from_any_other_document_and_from_one_it_cannot_say_it_of() {
        let dir = scratch("encrypted");
        let put = |name: &str, bytes: &[u8]| {
            std::fs::write(dir.join(name), bytes).unwrap();
            dir.join(name)
        };
        let locked = put("locked.pdf", b"%PDF-1.7\ntrailer << /Encrypt 4 0 R >>");
        let plain = put("plain.pdf", b"%PDF-1.7\ntrailer << >>");
        let image = put("scan.png", b"\x89PNG\r\n\x1a\n\0\0/Encrypt");
        assert_eq!(encryption_of(&locked, None), Some(true));
        assert_eq!(encryption_of(&plain, None), Some(false));
        assert_eq!(encryption_of(&image, None), Some(false));
        assert_eq!(encryption_of(&dir.join("gone.pdf"), None), None);
        assert_eq!(encryption_of(&locked, Some("fnv1a64:another:1")), None);
        // What opening them says, which decides whether text read by a vision model is kept.
        for (path, encrypted) in [(&locked, true), (&plain, false), (&image, false)] {
            assert_eq!(
                crate::preflight_document(path).unwrap().encrypted,
                encrypted
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Opening a file reads it once for its fingerprint; whether PageWise wrote in it was a whole read more (60.0).
    #[test]
    fn what_opening_a_pdf_saw_in_it_is_not_looked_for_again() {
        let dir = scratch("evidence");
        let path = dir.join("copy.pdf");
        std::fs::write(&path, b"%PDF-1.7\n/NM (pagewise-m-1)\n%%EOF").unwrap();
        let when = std::fs::metadata(&path).unwrap().modified().unwrap();
        crate::preflight_document(&path).unwrap();
        // Other bytes under the same stamp: who reads them again says no.
        std::fs::write(&path, b"%PDF-1.7\n/NM (somebody-m-1)\n%%EOF").unwrap();
        let file = std::fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(when).unwrap();
        assert!(crate::doc_check::markers_of(&path).unwrap().evidence);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The one of the three attributes a program can set. macOS lets none set its flag.
    #[cfg(windows)]
    #[test]
    fn a_file_that_is_not_on_this_disk_is_not_read_to_tell_whether_it_is_encrypted() {
        let dir = scratch("elsewhere");
        let path = dir.join("locked.pdf");
        std::fs::write(&path, b"%PDF-1.7\ntrailer << /Encrypt 4 0 R >>").unwrap();
        assert_eq!(encryption_of(&path, None), Some(true));
        let set = std::process::Command::new("attrib")
            .arg("+O")
            .arg(&path)
            .status();
        assert!(set.unwrap().success());
        assert_eq!(encryption_of(&path, None), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn its_list_is_not_a_store_name() {
        assert!(crate::store_io::store_file_name(LIST_FILE).is_none());
    }
}
