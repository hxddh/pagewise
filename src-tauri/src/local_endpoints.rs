//! Model endpoints on this computer or the local network, as the reader
//! approved them (47.1.0).
//!
//! `model_proxy` sends a request wherever the connection's `baseURL` in
//! `models.json` points, and the webview writes `models.json`. So a script in
//! the webview could point a connection at `http://127.0.0.1:6379` or a router
//! on the LAN and read the answer back through the proxy — past the page's
//! CSP. A local endpoint is often exactly what the reader wants (Ollama,
//! LM Studio, a gateway on the LAN), so it is not refused: the first request
//! to a local origin asks the reader, in a dialog the system draws and Rust
//! words, and a yes is kept here.
//!
//! - **Local** is loopback, private (RFC 1918, `100.64.0.0/10` shared space,
//!   IPv6 ULA `fc00::/7`), and link-local — the last refused outright
//!   elsewhere (`model_proxy::is_blocked_ip`).
//! - **Where it is enforced:** in `model_proxy`'s resolver for a direct
//!   connection, so the address checked is the address connected to; for a
//!   literal IP host, before anything is sent; through a proxy, by a local
//!   lookup before sending (see `model_proxy::proxied_target_is_local`).
//! - **Where approvals live:** `LIST_FILE` in the app data directory. Its name
//!   does not end in `.json`, so `store_io::store_file_name` refuses it and no
//!   store command the webview has can read or write it.
//! - A refusal is held for `DENIAL_HOLD`, so a burst of requests asks once;
//!   after that the reader is asked again — a slip of the hand is not forever.

use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex, Once};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

/// Where approved origins are kept. Deliberately NOT `.json` (see above).
pub(crate) const LIST_FILE: &str = "local-endpoints.list";
/// Kept at most; the oldest approvals go first.
const MAX_APPROVED: usize = 64;
/// How long a "Don't Allow" answers further requests to the same origin.
const DENIAL_HOLD: Duration = Duration::from_secs(30);

/// Approved origins, `scheme://host:port` as `model_proxy::origin_of` writes them.
static APPROVED: LazyLock<Mutex<Vec<String>>> = LazyLock::new(|| Mutex::new(Vec::new()));
static LOADED: Once = Once::new();
/// Recent refusals, by origin.
static DENIED: LazyLock<Mutex<Vec<(String, Instant)>>> = LazyLock::new(|| Mutex::new(Vec::new()));
/// One dialog at a time: requests that arrive while one is up wait for its answer.
static ASKING: Mutex<()> = Mutex::new(());

/// Whether `ip` is on this computer or the local network.
pub(crate) fn is_local_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                // Shared address space (carrier NAT, Tailscale).
                || (o[0] == 100 && (o[1] & 0xc0) == 64)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = crate::model_proxy::embedded_ipv4(v6) {
                if is_local_ip(IpAddr::V4(v4)) {
                    return true;
                }
            }
            let s0 = v6.segments()[0];
            v6.is_loopback() || (s0 & 0xfe00) == 0xfc00 || (s0 & 0xffc0) == 0xfe80
        }
    }
}

/// Whether a host, as written, names this computer: `localhost` and the
/// `.localhost` names RFC 6761 reserves for it, or a local IP literal.
pub(crate) fn is_local_host_literal(host: &str) -> bool {
    let h = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if h == "localhost" || h.ends_with(".localhost") {
        return true;
    }
    h.parse::<IpAddr>().is_ok_and(is_local_ip)
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

/// Whether the reader approved `origin`.
pub(crate) fn is_approved(origin: &str) -> bool {
    lock(&APPROVED).iter().any(|o| o == origin)
}

/// Record an approval in memory (the dialog's yes, or a test).
pub(crate) fn remember(origin: &str) {
    let mut list = lock(&APPROVED);
    list.retain(|o| o != origin);
    list.push(origin.to_string());
    let excess = list.len().saturating_sub(MAX_APPROVED);
    list.drain(..excess);
}

fn recently_denied(origin: &str, now: Instant) -> bool {
    let mut denied = lock(&DENIED);
    denied.retain(|(_, at)| now.duration_since(*at) < DENIAL_HOLD);
    denied.iter().any(|(o, _)| o == origin)
}

fn deny(origin: &str, now: Instant) {
    lock(&DENIED).push((origin.to_string(), now));
}

/// What to do about a request to a local origin, given what is known.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Decision {
    Send,
    Ask,
    Refuse,
}

pub(crate) fn decide(origin: &str, now: Instant) -> Decision {
    if is_approved(origin) {
        Decision::Send
    } else if recently_denied(origin, now) {
        Decision::Refuse
    } else {
        Decision::Ask
    }
}

/// Whether `origin` may be contacted: approved already, or approved now by
/// `ask` (which is the dialog in the app). One question at a time; whoever
/// waited behind it gets its answer without a second dialog. A request given
/// up on while it waited (`wanted`) asks nothing, and its silence is no refusal.
pub(crate) fn ensure_approved(
    origin: &str,
    wanted: impl FnOnce() -> bool,
    ask: impl FnOnce(&str) -> bool,
) -> bool {
    if decide(origin, Instant::now()) == Decision::Send {
        return true;
    }
    let _one_at_a_time = lock(&ASKING);
    match decide(origin, Instant::now()) {
        Decision::Send => true,
        Decision::Refuse => false,
        Decision::Ask if !wanted() => false,
        Decision::Ask => {
            if ask(origin) {
                remember(origin);
                true
            } else {
                deny(origin, Instant::now());
                false
            }
        }
    }
}

fn list_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(LIST_FILE))
}

/// The approvals list as it is written: a JSON array of origins. Anything that
/// is not an origin `model_proxy` would write is dropped.
fn parse_list(bytes: &[u8]) -> Vec<String> {
    serde_json::from_slice::<Vec<String>>(bytes)
        .unwrap_or_default()
        .into_iter()
        .filter(|o| crate::model_proxy::origin_of(o).as_deref() == Some(o.as_str()))
        .collect()
}

/// Read the approvals back, once per launch. A request that arrives while
/// another is reading waits for it (`Once`): seen as loaded before it was, the
/// list was empty and an approved address was asked about again.
pub(crate) fn load_once(app: &AppHandle) {
    LOADED.call_once(|| {
        let Some(file) = list_path(app) else {
            return;
        };
        if let Ok(bytes) = std::fs::read(file) {
            for origin in parse_list(&bytes) {
                remember(&origin);
            }
        }
    });
}

fn persist(app: &AppHandle) {
    let Some(file) = list_path(app) else {
        return;
    };
    let list = lock(&APPROVED).clone();
    if let Ok(json) = serde_json::to_vec(&list) {
        let _ = crate::store_io::write_atomic(&file, &json);
    }
}

/// The dialog's words, in the language the reader chose in Settings (the
/// system's otherwise). Written here, never by the webview: the question must
/// say what is really being allowed.
fn dialog_text(origin: &str, chinese: bool) -> (String, &'static str, &'static str) {
    if chinese {
        (
            format!(
                "一个模型连接要访问 {origin}，这是本机或局域网中的地址。\n\n\
                 只有当这是你自己设置的服务（例如 Ollama、LM Studio）时才允许。\
                 允许后 PageWise 会记住，不再询问。"
            ),
            "允许",
            "不允许",
        )
    } else {
        (
            format!(
                "A model connection wants to reach {origin}, an address on this \
                 computer or your local network.\n\nAllow it only if you set this \
                 service up yourself — Ollama or LM Studio, for example. PageWise \
                 remembers an approval and will not ask again."
            ),
            "Allow",
            "Don't Allow",
        )
    }
}

/// Whether a locale preference (and, for "system", the system's language) is Chinese.
fn prefers_chinese(pref: Option<&str>, system: Option<&str>) -> bool {
    match pref {
        Some("zh-CN") => true,
        Some("en") => false,
        _ => system.is_some_and(|l| l.to_ascii_lowercase().starts_with("zh")),
    }
}

pub(crate) fn reader_prefers_chinese(app: &AppHandle) -> bool {
    let pref = app
        .path()
        .app_data_dir()
        .ok()
        .and_then(|d| std::fs::read(d.join("preferences.json")).ok())
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|v| v.get("app")?.get("locale")?.as_str().map(str::to_string));
    // The system's own setting: an app started from the Finder or the Start
    // menu has no `LANG`.
    prefers_chinese(pref.as_deref(), sys_locale::get_locale().as_deref())
}

/// Ask the reader in a native dialog, and keep a yes. Blocking: call it off
/// the main thread (`model_request` runs in `spawn_blocking`).
pub(crate) fn ask_reader(app: &AppHandle, origin: &str) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let (message, allow, cancel) = dialog_text(origin, reader_prefers_chinese(app));
    let mut dialog = app
        .dialog()
        .message(message)
        .title("PageWise")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            allow.to_string(),
            cancel.to_string(),
        ));
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.parent(&window);
    }
    let yes = dialog.blocking_show();
    if yes {
        remember(origin);
        persist(app);
    }
    yes
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn local_addresses_are_loopback_private_shared_and_ula() {
        for local in [
            "127.0.0.1",
            "127.8.9.10",
            "10.0.0.2",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.20",
            "100.64.0.1",
            "100.127.255.254",
            "169.254.1.1",
            "::1",
            "fd12:3456::1",
            "fc00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "::ffff:192.168.0.1",
        ] {
            assert!(is_local_ip(ip(local)), "{local}");
        }
        for public in [
            "8.8.8.8",
            "172.32.0.1",
            "100.128.0.1",
            "1.1.1.1",
            "2606:4700::1111",
            "::ffff:8.8.8.8",
        ] {
            assert!(!is_local_ip(ip(public)), "{public}");
        }
    }

    #[test]
    fn localhost_names_and_local_literals_are_local_as_written() {
        for local in [
            "localhost",
            "LOCALHOST",
            "ollama.localhost",
            "localhost.",
            "127.0.0.1",
            "[::1]",
            "192.168.0.9",
        ] {
            assert!(is_local_host_literal(local), "{local}");
        }
        for other in [
            "api.openai.com",
            "localhost.example.com",
            "8.8.8.8",
            "notlocalhost",
        ] {
            assert!(!is_local_host_literal(other), "{other}");
        }
    }

    #[test]
    fn the_reader_is_asked_once_per_origin_and_a_yes_is_kept() {
        let origin = "http://127.0.0.1:41001";
        let mut asked = 0;
        assert!(ensure_approved(
            origin,
            || true,
            |_| {
                asked += 1;
                true
            }
        ));
        assert!(ensure_approved(
            origin,
            || true,
            |_| {
                asked += 1;
                false
            }
        ));
        assert_eq!(asked, 1, "approved once, not asked again");
        assert_eq!(decide(origin, Instant::now()), Decision::Send);
        // Another port is another origin.
        assert_eq!(
            decide("http://127.0.0.1:41002", Instant::now()),
            Decision::Ask
        );
    }

    #[test]
    fn a_no_refuses_a_burst_then_asks_again() {
        let origin = "http://192.168.77.1:41003";
        assert!(!ensure_approved(origin, || true, |_| false));
        let mut asked = false;
        assert!(!ensure_approved(
            origin,
            || true,
            |_| {
                asked = true;
                true
            }
        ));
        assert!(!asked, "a burst behind a no is not asked again");
        let later = Instant::now() + DENIAL_HOLD + Duration::from_secs(1);
        assert_eq!(decide(origin, later), Decision::Ask);
    }

    #[test]
    fn the_list_is_unreachable_from_the_store_commands_and_read_strictly() {
        assert!(crate::store_io::store_file_name(LIST_FILE).is_none());
        assert_eq!(
            parse_list(
                br#"["http://127.0.0.1:11434","http://127.0.0.1:11434/v1","junk",7,"ftp://x:1"]"#
            ),
            Vec::<String>::new(),
            "an array with any non-string is not a list"
        );
        assert_eq!(
            parse_list(br#"["http://127.0.0.1:11434","http://127.0.0.1:11434/v1","junk"]"#),
            vec!["http://127.0.0.1:11434".to_string()]
        );
        assert!(parse_list(b"{broken").is_empty());
    }

    #[test]
    fn the_dialog_speaks_the_readers_language_and_names_the_origin() {
        assert!(prefers_chinese(Some("zh-CN"), None));
        assert!(!prefers_chinese(Some("en"), Some("zh_CN.UTF-8")));
        assert!(prefers_chinese(Some("system"), Some("zh_CN.UTF-8")));
        assert!(!prefers_chinese(None, Some("en_US.UTF-8")));
        assert!(!prefers_chinese(None, None));
        let (en, allow, _) = dialog_text("http://127.0.0.1:11434", false);
        assert!(en.contains("http://127.0.0.1:11434") && allow == "Allow");
        let (zh, allow, _) = dialog_text("http://127.0.0.1:11434", true);
        assert!(zh.contains("http://127.0.0.1:11434") && allow == "允许");
    }
}
