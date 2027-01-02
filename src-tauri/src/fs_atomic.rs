//! Shared crash-safe atomic file writing and Windows-safe rename retry (41.0).
//!
//! Unifies the four previously duplicated temp-file + fsync + rename loops across
//! `store_io.rs`, `secrets.rs`, and `annotate.rs`. On Windows, transient antivirus
//! (Defender), Search Indexer, and OneDrive locks return `ERROR_SHARING_VIOLATION`
//! (32) or `ERROR_LOCK_VIOLATION` (33) in addition to `ERROR_ACCESS_DENIED` (5),
//! so retries match all three with bounded exponential backoff (~635 ms total).

use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

/// Retries for transient Windows sharing/AV locks: 5 + 10 + 20 + 40 + 80 + 160 + 320 = 635 ms.
const WINDOWS_RENAME_RETRIES: u32 = 7;

/// Whether a rename error on Windows is a transient sharing, lock, or access-denied race.
pub(crate) fn is_retryable_windows_rename_err(e: &io::Error) -> bool {
    e.kind() == io::ErrorKind::PermissionDenied || matches!(e.raw_os_error(), Some(5 | 32 | 33))
}

/// Rename `from` over `to`, retrying transient Windows sharing/AV/indexer locks.
pub(crate) fn rename_with_retry(from: &Path, to: &Path) -> io::Result<()> {
    let mut attempt = 0u32;
    loop {
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e)
                if cfg!(windows)
                    && is_retryable_windows_rename_err(&e)
                    && attempt < WINDOWS_RENAME_RETRIES =>
            {
                std::thread::sleep(Duration::from_millis(5u64 << attempt));
                attempt += 1;
            }
            Err(e) => return Err(e),
        }
    }
}

/// Whether a disk answered that it cannot do this kind of flush, not that the flush failed.
fn cannot_sync(e: &io::Error) -> bool {
    // ENOTTY and EINVAL everywhere; ENOTSUP and EOPNOTSUPP as macOS and Linux number them.
    let codes: &[i32] = if cfg!(target_vendor = "apple") {
        &[25, 22, 45, 102]
    } else {
        &[25, 22, 95]
    };
    cfg!(unix) && e.raw_os_error().is_some_and(|code| codes.contains(&code))
}

/// `sync_all`, on disks that cannot do it too (59.0). On a Mac it asks for a full flush, which a network share
/// refuses: every export to one failed. Then `plain` is asked, and a disk that has no flush at all has what
/// was written to it, as any program's file does.
fn sync_with(
    full: impl FnOnce() -> io::Result<()>,
    plain: impl FnOnce() -> io::Result<()>,
) -> io::Result<()> {
    match full() {
        Err(e) if cannot_sync(&e) => match plain() {
            Err(e) if cannot_sync(&e) => Ok(()),
            done => done,
        },
        done => done,
    }
}

/// Flush `file` to its disk, as far as the disk can.
pub(crate) fn sync_file(file: &File) -> io::Result<()> {
    sync_with(
        || file.sync_all(),
        || {
            #[cfg(unix)]
            {
                use std::os::fd::AsRawFd;
                unsafe extern "C" {
                    fn fsync(fd: std::ffi::c_int) -> std::ffi::c_int;
                }
                // SAFETY: the descriptor of a file that is open for the length of the call.
                if unsafe { fsync(file.as_raw_fd()) } != 0 {
                    return Err(io::Error::last_os_error());
                }
            }
            Ok(())
        },
    )
}

/// Commit a fully written and fsynced temp file to `path`, removing `tmp` on error.
pub(crate) fn commit_temp(tmp: &Path, path: &Path) -> io::Result<()> {
    if let Err(e) = rename_with_retry(tmp, path) {
        let _ = std::fs::remove_file(tmp);
        return Err(e);
    }
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    if let Ok(dir) = File::open(parent) {
        let _ = sync_file(&dir);
    }
    Ok(())
}

/// Open an exclusively created sibling temp file named `.pagewise-<pid>-<seq>.tmp`.
/// `seq_offset` separates namespaces (`0` for store_io, `1<<40` for annotate, `2<<40` for secrets)
/// while keeping every temp file sweepable by `store_io::sweep_stale_temps`.
pub(crate) fn create_temp_file(
    parent: &Path,
    counter: &AtomicU64,
    seq_offset: u64,
    private_mode: bool,
) -> io::Result<(PathBuf, File)> {
    std::fs::create_dir_all(parent)?;
    let seq = seq_offset + counter.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(".pagewise-{}-{seq}.tmp", std::process::id()));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    if private_mode {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    #[cfg(not(unix))]
    let _ = private_mode;
    let file = opts.open(&tmp)?;
    Ok((tmp, file))
}

/// Atomically write `bytes` to `path` via a sibling temp file + `sync_all` + rename.
/// When `private_mode` is true, enforces `0600` permissions on Unix.
pub(crate) fn write_atomic_bytes(
    path: &Path,
    bytes: &[u8],
    counter: &AtomicU64,
    seq_offset: u64,
    private_mode: bool,
) -> io::Result<()> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let (tmp, mut file) = create_temp_file(parent, counter, seq_offset, private_mode)?;
    if let Err(e) = file.write_all(bytes).and_then(|()| sync_file(&file)) {
        drop(file);
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    drop(file);
    #[cfg(unix)]
    if private_mode {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    commit_temp(&tmp, path)
}

/// Create a directory readable by its owner only, and make one that is there so: the stores hold what the reader
/// wrote, and the snapshots the full text of their documents.
pub(crate) fn ensure_private_dir(dir: &Path) -> io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn a_disk_that_cannot_flush_fully_is_flushed_plainly_and_a_failed_flush_fails() {
        let refused = || {
            io::Error::from_raw_os_error(if cfg!(target_vendor = "apple") {
                45
            } else {
                95
            })
        };
        let broken = || io::Error::from_raw_os_error(5);
        let mut asked = 0;
        let mut run = |full: Option<io::Error>, plain: Option<io::Error>| {
            sync_with(
                || full.map_or(Ok(()), Err),
                || {
                    asked += 1;
                    plain.map_or(Ok(()), Err)
                },
            )
            .is_ok()
        };
        assert!(run(None, Some(broken())));
        assert!(run(Some(refused()), None));
        assert!(run(Some(refused()), Some(refused())));
        assert!(!run(Some(refused()), Some(broken())));
        assert!(!run(Some(broken()), None));
        assert_eq!(asked, 3);
        // The plain flush itself, on a real file.
        let path = std::env::temp_dir().join(format!("pagewise-sync-{}", std::process::id()));
        assert!(sync_file(&File::create(&path).unwrap()).is_ok());
        let _ = std::fs::remove_file(&path);
    }

    #[cfg(unix)]
    #[test]
    fn a_directory_others_could_read_is_made_the_owners() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("pagewise-private-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mode = || std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
        ensure_private_dir(&dir).unwrap();
        assert_eq!(mode(), 0o700);
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        ensure_private_dir(&dir).unwrap();
        assert_eq!(mode(), 0o700);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn recognizes_windows_sharing_and_lock_violations() {
        assert!(is_retryable_windows_rename_err(&io::Error::new(
            io::ErrorKind::PermissionDenied,
            "denied"
        )));
        assert!(is_retryable_windows_rename_err(
            &io::Error::from_raw_os_error(5)
        ));
        assert!(is_retryable_windows_rename_err(
            &io::Error::from_raw_os_error(32)
        ));
        assert!(is_retryable_windows_rename_err(
            &io::Error::from_raw_os_error(33)
        ));
        assert!(!is_retryable_windows_rename_err(&io::Error::new(
            io::ErrorKind::NotFound,
            "missing"
        )));
    }
}
