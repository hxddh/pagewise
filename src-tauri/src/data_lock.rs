//! One process to a data directory (61.0).
//!
//! The single-instance plugin finds the running app over the session's D-Bus on Linux, and by a mutex of the login
//! session on Windows. Without that bus, or from a second login, two processes ran on one data directory: each
//! holds every store whole in memory and writes all of it, so the marks and conversations saved by one were
//! gone with the next save of the other. The system's own lock on a file in the directory is asked last, after
//! the plugin had its chance to hand a second launch over. The system lets go of it when the process ends, however
//! it ends: a crash locks nobody out.

use std::fs::{File, TryLockError};
use std::path::Path;
use std::time::{Duration, Instant};

use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

/// Not `.json`: see `store_io::store_file_name`.
const LOCK_FILE: &str = "pagewise.lock";
/// How long the process before this one may take to end: an update's restart starts the new one first.
const LAST_ONE_ENDS: Duration = Duration::from_secs(3);

/// Held until the process ends.
static HELD: std::sync::OnceLock<File> = std::sync::OnceLock::new();

enum Claim {
    Ours(File),
    Taken,
    /// The disk has no locks, or the file cannot be made: not a reason to keep the reader out.
    Unknown,
}

fn claim(dir: &Path, wait: Duration) -> Claim {
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join(LOCK_FILE));
    let Ok(file) = file else {
        return Claim::Unknown;
    };
    let until = Instant::now() + wait;
    loop {
        match file.try_lock() {
            Ok(()) => return Claim::Ours(file),
            Err(TryLockError::WouldBlock) if Instant::now() < until => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(TryLockError::WouldBlock) => return Claim::Taken,
            Err(TryLockError::Error(_)) => return Claim::Unknown,
        }
    }
}

fn message(chinese: bool) -> &'static str {
    if chinese {
        "PageWise 已经打开，正在使用同一份数据。请在已打开的窗口中继续；这一个将关闭，没有改动任何内容。"
    } else {
        "PageWise is already open and using the same data. Go on in the window that is open: this one closes, and has changed nothing."
    }
}

/// Make the data directory the reader's alone, and this process the only one that writes there. False when
/// another is: the reader is told, and this process ends. Nothing may be written, nor a window made, before it.
pub fn only_one_here(app: &tauri::AppHandle) -> bool {
    let Ok(dir) = app.path().app_data_dir() else {
        return true;
    };
    let _ = crate::fs_atomic::ensure_private_dir(&dir);
    match claim(&dir, LAST_ONE_ENDS) {
        Claim::Ours(file) => {
            let _ = HELD.set(file);
            true
        }
        Claim::Unknown => true,
        Claim::Taken => {
            let message = message(crate::local_endpoints::reader_prefers_chinese(app));
            eprintln!("{message}");
            app.dialog()
                .message(message)
                .title("PageWise")
                .kind(MessageDialogKind::Info)
                .show(|_| std::process::exit(1));
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_process_is_told_and_the_next_one_after_it_ends_is_not() {
        let dir = std::env::temp_dir().join(format!("pw-lock-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        crate::fs_atomic::ensure_private_dir(&dir).unwrap();
        let none = Duration::ZERO;
        let Claim::Ours(first) = claim(&dir, none) else {
            panic!("free, and not given");
        };
        assert!(matches!(claim(&dir, none), Claim::Taken));
        // One that is just ending is waited for.
        let ending = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(120));
            drop(first);
        });
        let next = claim(&dir, Duration::from_secs(5));
        assert!(matches!(next, Claim::Ours(_)));
        ending.join().unwrap();
        // The file a crash left there is no lock.
        drop(next);
        assert!(dir.join(LOCK_FILE).exists());
        assert!(matches!(claim(&dir, none), Claim::Ours(_)));
        assert!(matches!(
            claim(&dir.join("not there"), none),
            Claim::Unknown
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_killed_process_leaves_no_lock() {
        let dir = std::env::temp_dir().join(format!("pw-lock-kill-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut other = std::process::Command::new("sh")
            .args(["-c", "exec 9>\"$0\"; flock 9; exec sleep 60"])
            .arg(dir.join(LOCK_FILE))
            .spawn()
            .unwrap();
        let until = Instant::now() + Duration::from_secs(5);
        while !matches!(claim(&dir, Duration::ZERO), Claim::Taken) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(matches!(claim(&dir, Duration::ZERO), Claim::Taken));
        other.kill().unwrap();
        other.wait().unwrap();
        assert!(matches!(
            claim(&dir, Duration::from_secs(5)),
            Claim::Ours(_)
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
