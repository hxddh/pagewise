//! Model requests, sent from Rust so the API key never reaches the webview (39.0).
//!
//! The webview hands this module the request it would have sent, without
//! credentials, and the id of the connection it is for (v45,
//! `docs/MODEL-CONFIG.md`). Then:
//!
//!   - the connection's `kind` and `baseURL` are read from `models.json`
//!     (`models.connections[]`); an unknown connection is refused, and so is
//!     any URL whose origin is not the `baseURL`'s, or that names a metadata
//!     or link-local host;
//!   - credential headers the webview sent are dropped, and a key is added
//!     here or not at all: never for `ollama`; a session-only or typed test
//!     key (`apiKey`) for the configured origin; else the stored key, only
//!     when the configured origin is still the one it was saved for — if the
//!     base URL moved to another origin, the request is refused so the reader
//!     enters the key again;
//!   - the response goes back through a channel: status and headers first, so
//!     an error body still reaches `llm-errors.ts` (a 4xx/5xx is a response,
//!     not an error), then the body as it arrives, then an end or an error;
//!   - each read has a deadline, and a cancel from the webview (its
//!     `AbortSignal`) is checked between reads.
//!
//! Proxies: `HTTPS_PROXY` / `ALL_PROXY` (with `NO_PROXY`) from the environment
//! first, then the operating system's proxy setting (macOS `scutil --proxy`,
//! Windows Internet Options), then `HTTP_PROXY` — see `system_proxy.rs`. PAC
//! files and WPAD are not honoured. TLS uses the
//! platform's certificate verifier, so a corporate root CA installed in the OS
//! is trusted as it was by the webview.

use std::cell::RefCell;
use std::collections::HashMap;
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};
use ureq::http::Uri;
use ureq::unversioned::transport::{
    Buffers, ConnectionDetails, Connector, DefaultConnector, NextTimeout, Transport,
};

use crate::local_endpoints;
use crate::secrets;

/// One read of the response may wait this long. Longer than a model on this
/// computer may take before its first byte (20 min, 54.0); the webview's own
/// deadlines (`agent-timeouts.ts`) cancel before it.
const READ_TIMEOUT: Duration = Duration::from_secs(21 * 60);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// A model response is text; anything past this is not one.
const MAX_RESPONSE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_REQUEST_BYTES: usize = 64 * 1024 * 1024;
const READ_BUF_BYTES: usize = 16 * 1024;

/// Headers the webview may not set: credentials (the key is added here or not
/// at all), and the ones the HTTP client owns.
const DROPPED_HEADERS: &[&str] = &[
    "authorization",
    "proxy-authorization",
    "x-api-key",
    "api-key",
    "cookie",
    "host",
    "content-length",
    "connection",
    "transfer-encoding",
    "accept-encoding",
    "keep-alive",
    "upgrade",
    "te",
    "trailer",
];

/// Refresh OS/env proxy settings at most once every 5 seconds so toggling a
/// system proxy (Clash, VPN) takes effect without restarting the app (40.0).
const PROXY_REFRESH_EVERY: Duration = Duration::from_secs(5);

/// Which addresses a connection may go to (43): everything but link-local and
/// cloud-metadata addresses. A configured endpoint may be loopback or on the
/// LAN (Ollama, LM Studio, a self-hosted gateway), so those stay reachable —
/// once the reader has approved that origin (47.1.0, `local_endpoints`): the
/// webview writes `models.json`, so a base URL alone is not the reader's word.
///
/// The addresses are vetted where ureq resolves them — in the agent's own
/// resolver — so the address checked is the address connected to. Until 43 a
/// separate lookup was checked first and ureq looked the name up again, which
/// a DNS answer that changed in between (rebinding) walked straight past; and
/// a failed check-lookup let the request through.
fn ip_allowed(ip: std::net::IpAddr) -> bool {
    !is_blocked_ip(ip)
}

/// ureq's own resolver, keeping only the addresses `ip_allowed` allows; none left
/// is an error (fail closed), as is a failed lookup. A local address
/// (`local_endpoints::is_local_ip`) is kept only for an origin the reader
/// approved; when a name resolves to one, the error says so
/// (`LOCAL_UNAPPROVED`) and `run` asks the reader, then tries once more.
///
/// With a proxy configured ureq does not resolve the target at all — the proxy
/// does — and only the proxy's own address comes through here (it is
/// typically loopback, which is allowed: the reader configured the proxy, not
/// the webview). The target is vetted in `run` instead, by a local lookup
/// (`proxied_target`).
#[derive(Debug)]
struct VettedResolver;

/// The resolver's refusal of a local address no one approved.
const LOCAL_UNAPPROVED: &str =
    "refusing to connect: a local-network address the reader has not approved";
/// What the webview hears when the reader said no.
const LOCAL_REFUSED: &str =
    "PageWise was not allowed to contact this address on your computer or local network";

/// Whether `uri` is the configured proxy itself (what ureq resolves when it
/// proxies), rather than a request's target.
fn is_the_proxy(uri: &Uri, config: &ureq::config::Config) -> bool {
    let Some(proxy) = config.proxy() else {
        return false;
    };
    let unbracket = |h: &str| {
        h.trim_start_matches('[')
            .trim_end_matches(']')
            .to_ascii_lowercase()
    };
    uri.host()
        .is_some_and(|h| unbracket(h) == unbracket(proxy.host()))
        && uri.port_u16().unwrap_or(proxy.port()) == proxy.port()
}

/// The addresses a target may be connected to: blocked ones never, local
/// ones only when `local_ok`. `Err(true)` when an unapproved local one was
/// found — beside a public one too: a NAS with a public IPv6 address is often
/// reachable only at its 192.168 one, and dropping that failed with no
/// question asked. `Err(false)` when nothing usable was.
fn vet_addrs(
    found: impl IntoIterator<Item = std::net::SocketAddr>,
    local_ok: bool,
) -> Result<Vec<std::net::SocketAddr>, bool> {
    let mut kept = Vec::new();
    for addr in found {
        if !ip_allowed(addr.ip()) {
            continue;
        }
        if !local_ok && local_endpoints::is_local_ip(addr.ip()) {
            return Err(true);
        }
        kept.push(addr);
    }
    if kept.is_empty() {
        Err(false)
    } else {
        Ok(kept)
    }
}

impl ureq::unversioned::resolver::Resolver for VettedResolver {
    fn resolve(
        &self,
        uri: &Uri,
        config: &ureq::config::Config,
        timeout: ureq::unversioned::transport::NextTimeout,
    ) -> Result<ureq::unversioned::resolver::ResolvedSocketAddrs, ureq::Error> {
        let found = ureq::unversioned::resolver::DefaultResolver::default()
            .resolve(uri, config, timeout)?;
        let local_ok = is_the_proxy(uri, config)
            || origin_string(uri).is_some_and(|o| local_endpoints::is_approved(&o));
        match vet_addrs(found.iter().copied(), local_ok) {
            Ok(addrs) => {
                let mut kept = self.empty();
                for addr in addrs {
                    kept.push(addr);
                }
                Ok(kept)
            }
            Err(held_back) => Err(ureq::Error::Io(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                if held_back {
                    LOCAL_UNAPPROVED
                } else {
                    "refusing to connect: the host resolves only to addresses PageWise does not contact"
                },
            ))),
        }
    }
}

struct CachedProxyAgent {
    checked_at: std::time::Instant,
    key: String,
    agent: ureq::Agent,
    bypass: Vec<String>,
}

static PROXY_CACHE: LazyLock<Mutex<Option<CachedProxyAgent>>> = LazyLock::new(|| Mutex::new(None));

/// For loopback and bypassed hosts: never through a proxy.
static DIRECT: LazyLock<ureq::Agent> = LazyLock::new(|| agent_with(None));

/// The agent for `url`: direct for loopback and bypassed hosts, else through
/// the configured proxy.
fn agent_for(url: &Uri) -> ureq::Agent {
    let host = url.host().unwrap_or("");
    if crate::system_proxy::is_loopback(host) {
        return DIRECT.clone();
    }
    {
        let cache = PROXY_CACHE.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(c) = cache.as_ref() {
            if c.checked_at.elapsed() < PROXY_REFRESH_EVERY {
                if crate::system_proxy::is_bypassed(host, &c.bypass) {
                    return DIRECT.clone();
                }
                return c.agent.clone();
            }
        }
    }
    // Resolve outside the lock so spawning `scutil`/`reg.exe` never stalls other requests (42.0).
    let resolved = crate::system_proxy::resolve_proxy();
    let mut cache = PROXY_CACHE.lock().unwrap_or_else(|p| p.into_inner());
    let reuse = cache.as_ref().is_some_and(|c| c.key == resolved.key);
    if reuse {
        if let Some(c) = cache.as_mut() {
            c.checked_at = std::time::Instant::now();
            c.bypass = resolved.bypass;
        }
    } else {
        let has_proxy = resolved.proxy.is_some();
        *cache = Some(CachedProxyAgent {
            checked_at: std::time::Instant::now(),
            key: resolved.key,
            agent: if has_proxy {
                agent_with(resolved.proxy)
            } else {
                DIRECT.clone()
            },
            bypass: resolved.bypass,
        });
    }
    if let Some(c) = cache.as_ref() {
        if crate::system_proxy::is_bypassed(host, &c.bypass) {
            return DIRECT.clone();
        }
        if c.agent.config().proxy().is_some() {
            return c.agent.clone();
        }
    }
    DIRECT.clone()
}

fn agent_with(proxy: Option<ureq::Proxy>) -> ureq::Agent {
    let tls = ureq::tls::TlsConfig::builder()
        .root_certs(ureq::tls::RootCerts::PlatformVerifier)
        .build();
    let config = ureq::Agent::config_builder()
        // A 4xx/5xx is the provider's answer, and its body says why.
        .http_status_as_error(false)
        .timeout_connect(Some(CONNECT_TIMEOUT))
        .timeout_per_read(Some(READ_TIMEOUT))
        .timeout_per_write(Some(READ_TIMEOUT))
        // Never follow redirects automatically: a 302/307 could pivot to loopback,
        // metadata, or a third-party host without re-checking origin policy (41.0).
        .max_redirects(0)
        .user_agent("PageWise")
        .tls_config(tls)
        // Environment first, then the OS setting (`system_proxy.rs`).
        .proxy(proxy)
        .build();
    ureq::Agent::with_parts(
        config,
        DefaultConnector::new().chain(Stoppable),
        VettedResolver,
    )
}

thread_local! {
    /// Set once the webview gives up on the request this thread is making.
    static GIVEN_UP: RefCell<Option<Arc<AtomicBool>>> = const { RefCell::new(None) };
}

/// Puts `GIVEN_UP` in place for one request, and takes it away after.
struct Watched;

impl Watched {
    fn new(cancelled: &Arc<AtomicBool>) -> Self {
        GIVEN_UP.set(Some(Arc::clone(cancelled)));
        Watched
    }
}

impl Drop for Watched {
    fn drop(&mut self) {
        GIVEN_UP.set(None);
    }
}

fn given_up() -> bool {
    GIVEN_UP.with_borrow(|flag| flag.as_ref().is_some_and(|f| f.load(Ordering::SeqCst)))
}

/// How soon a stopped request lets its connection go.
const STOP_CHECK: Duration = Duration::from_millis(250);

/// A connection whose wait for an answer ends when the reader presses Stop (54.0).
/// The flag was looked at between reads only: a model on this computer that reads a
/// long page sends nothing for minutes, went on with a question no one waited for,
/// and kept the next one waiting behind it.
#[derive(Debug)]
struct Stoppable;

#[derive(Debug)]
struct StoppableTransport(Box<dyn Transport>);

impl Connector<Box<dyn Transport>> for Stoppable {
    type Out = StoppableTransport;

    fn connect(
        &self,
        _details: &ConnectionDetails,
        chained: Option<Box<dyn Transport>>,
    ) -> Result<Option<Self::Out>, ureq::Error> {
        Ok(chained.map(StoppableTransport))
    }
}

impl Transport for StoppableTransport {
    fn buffers(&mut self) -> &mut dyn Buffers {
        self.0.buffers()
    }

    fn transmit_output(&mut self, amount: usize, timeout: NextTimeout) -> Result<(), ureq::Error> {
        self.0.transmit_output(amount, timeout)
    }

    fn await_input(&mut self, timeout: NextTimeout) -> Result<bool, ureq::Error> {
        let whole = timeout.for_read();
        let started = Instant::now();
        loop {
            if given_up() {
                return Err(std::io::Error::from(std::io::ErrorKind::ConnectionAborted).into());
            }
            let left = whole.after.saturating_sub(started.elapsed());
            if left.is_zero() {
                return Err(ureq::Error::Timeout(whole.reason));
            }
            let slice = NextTimeout {
                after: left.min(STOP_CHECK).into(),
                per_read: None,
                ..whole
            };
            match self.0.await_input(slice) {
                // Nothing came in this slice; what did arrive of a TLS record is kept below.
                Err(ureq::Error::Timeout(_)) => continue,
                other => return other,
            }
        }
    }

    fn is_open(&mut self) -> bool {
        self.0.is_open()
    }

    fn is_tls(&self) -> bool {
        self.0.is_tls()
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelRequest {
    /// The webview's name for this request, for `model_request_cancel`.
    id: String,
    url: String,
    method: String,
    #[serde(default)]
    headers: Vec<(String, String)>,
    body: Option<String>,
    /// The `Connection.id` in `models.json` this request is for.
    connection: String,
    /// A key held for this session only (the OS store refused it), or one
    /// typed for a test. Never the stored key, which is added here.
    api_key: Option<String>,
}

/// Cancellation flags of the requests in flight, by the webview's id.
#[derive(Default, Clone)]
pub struct ModelRequests(Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>);

impl ModelRequests {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<AtomicBool>>> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }
}

/// `(scheme, host, port)` of a URL, lower-cased, with the scheme's default port.
fn origin(uri: &Uri) -> Option<(String, String, u16)> {
    let scheme = uri.scheme_str()?.to_ascii_lowercase();
    let default_port = match scheme.as_str() {
        "https" => 443,
        "http" => 80,
        _ => return None,
    };
    let host = uri
        .host()?
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    if host.is_empty() {
        return None;
    }
    Some((scheme, host, uri.port_u16().unwrap_or(default_port)))
}

/// The origin of a base URL as `scheme://host:port` (IPv6 hosts in brackets),
/// the form a key's bound origin is stored in; None unless http or https.
pub(crate) fn origin_of(base: &str) -> Option<String> {
    origin_string(&base.trim().parse::<Uri>().ok()?)
}

/// `origin_of` for a parsed URI.
fn origin_string(uri: &Uri) -> Option<String> {
    let (scheme, host, port) = origin(uri)?;
    Some(if host.contains(':') {
        format!("{scheme}://[{host}]:{port}")
    } else {
        format!("{scheme}://{host}:{port}")
    })
}

fn same_origin(url: &Uri, base: &str) -> bool {
    let base = base.trim();
    if base.is_empty() {
        return false;
    }
    let Ok(base_uri) = base.parse::<Uri>() else {
        return false;
    };
    match (origin(url), origin(&base_uri)) {
        (Some(a), Some(b)) => a == b,
        _ => false,
    }
}

/// The IPv4 address an IPv6 address carries, for the transition formats that
/// route to it: IPv4-mapped `::ffff:a.b.c.d`, IPv4-compatible `::a.b.c.d`
/// (deprecated, still parsed by stacks), NAT64 `64:ff9b::/96`, 6to4
/// `2002:aabb:ccdd::/16` and Teredo `2001:0::/32` (client address inverted in
/// the last 32 bits). `::` and `::1` are themselves, not IPv4.
pub(crate) fn embedded_ipv4(v6: std::net::Ipv6Addr) -> Option<std::net::Ipv4Addr> {
    use std::net::Ipv4Addr;
    if let Some(mapped) = v6.to_ipv4_mapped() {
        return Some(mapped);
    }
    let s = v6.segments();
    let v4 = |hi: u16, lo: u16| Ipv4Addr::from((u32::from(hi) << 16) | u32::from(lo));
    if s[..6] == [0; 6] && !(s[6] == 0 && s[7] <= 1) {
        return Some(v4(s[6], s[7]));
    }
    if s[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
        return Some(v4(s[6], s[7]));
    }
    if s[0] == 0x2002 {
        return Some(v4(s[1], s[2]));
    }
    if s[0] == 0x2001 && s[1] == 0 {
        return Some(v4(!s[6], !s[7]));
    }
    None
}

/// Whether an IP address is cloud-metadata, link-local, or unspecified (42.0),
/// including when it is carried inside an IPv6 transition address (43).
fn is_blocked_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_link_local()
                || v4.is_unspecified()
                // Alibaba Cloud IMDS (100.100.100.200) and Oracle Cloud IMDS (192.0.0.192).
                || o == [100, 100, 100, 200]
                || o == [192, 0, 0, 192]
        }
        std::net::IpAddr::V6(v6) => {
            if let Some(v4) = embedded_ipv4(v6) {
                if is_blocked_ip(std::net::IpAddr::V4(v4)) {
                    return true;
                }
            }
            let segs = v6.segments();
            // fe80::/10 link-local, :: unspecified, fd00:ec2::254 canonical AWS IPv6 IMDS
            const AWS_IMDS_V6: std::net::Ipv6Addr =
                std::net::Ipv6Addr::new(0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254);
            (segs[0] & 0xffc0) == 0xfe80 || v6.is_unspecified() || v6 == AWS_IMDS_V6
        }
    }
}

/// Block link-local and cloud-metadata hosts unconditionally (AWS/GCP/Azure/Alibaba/Oracle IMDS).
fn is_metadata_or_link_local(host: &str) -> bool {
    let h = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if matches!(
        h.as_str(),
        "metadata"
            | "metadata.goog"
            | "metadata.google.internal"
            | "instance-data"
            | "instance-data.ec2.internal"
            | "metadata.tencentyun.com"
    ) {
        return true;
    }
    if let Ok(ip) = h.parse::<std::net::IpAddr>() {
        return is_blocked_ip(ip);
    }
    false
}

/// A host written as an IPv4 address in any form but the dotted quad (47.1.0):
/// `2852039166`, `0xa9fea9fe`, `0251.0376.0251.0376`, `169.254.43518`. Rust
/// reads none of these as an address, so the checks here would take them for
/// names — but a proxy, or the system's resolver, reads them as the address
/// they encode. The WHATWG URL rule: a host whose last label is a number
/// (decimal, or `0x` hex) is an IPv4 address, and must then be a plain one.
fn is_odd_ipv4_form(host: &str) -> bool {
    let h = host.strip_suffix('.').unwrap_or(host);
    let last = h.rsplit('.').next().unwrap_or("");
    let numeric = !last.is_empty()
        && (last.bytes().all(|b| b.is_ascii_digit())
            || last
                .strip_prefix("0x")
                .or_else(|| last.strip_prefix("0X"))
                .is_some_and(|hex| hex.bytes().all(|b| b.is_ascii_hexdigit())));
    numeric && (h != host || h.parse::<std::net::Ipv4Addr>().is_err())
}

/// A host the webview named, checked as written: an IP literal against
/// `ip_allowed`, a name for the names of metadata services, and no IPv4
/// address in a form only a resolver would read. Names are vetted again where
/// they resolve (`VettedResolver`) when PageWise resolves them, and by a local
/// lookup before a proxy resolves them (`proxied_target`).
fn host_literal_allowed(host: &str) -> bool {
    !is_metadata_or_link_local(host) && !is_odd_ipv4_form(host)
}

/// How long a local lookup may take before the request goes on without it.
const LOOKUP_WAIT: Duration = Duration::from_secs(3);
/// How long a name the local DNS did not answer for is not looked up again:
/// behind a proxy with no local DNS every request waited `LOOKUP_WAIT`.
const UNANSWERED_FOR: Duration = Duration::from_secs(300);

/// What a local lookup of a proxied target found: `Err` when it names a
/// blocked address, else whether any address is local. `0.0.0.0` and `::` are
/// how a filtering DNS says "no answer", so they count as none: the proxy
/// resolves the name itself.
fn vet_proxied(addrs: &[std::net::IpAddr]) -> Result<bool, String> {
    if addrs
        .iter()
        .any(|ip| !ip.is_unspecified() && !ip_allowed(*ip))
    {
        return Err("Refusing to contact this address".to_string());
    }
    Ok(addrs.iter().any(|ip| local_endpoints::is_local_ip(*ip)))
}

/// A target the proxy will resolve, looked up here first (47.1.0): a name
/// such as `169.254.169.254.nip.io` or `localtest.me` resolves to an address
/// the resolver above would refuse or ask about, and ureq never shows it the
/// target when it proxies. Where the lookup fails or is slow — DNS reachable
/// only through the proxy — the request goes on: the proxy resolves it, as
/// before. That leaves a name that resolves differently here and at the proxy
/// (DNS rebinding timed between the two); the literal checks still hold.
fn proxied_target(host: &str, port: u16) -> Result<bool, String> {
    use std::net::ToSocketAddrs;
    let host = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        return vet_proxied(&[ip]);
    }
    vet_proxied(&lookup(&host, port, |host, port| {
        (host, port)
            .to_socket_addrs()
            .map(|it| it.map(|a| a.ip()).collect())
            .unwrap_or_default()
    }))
}

/// Names whose lookup was too slow, when, and what it found in the end.
type Slow = std::collections::HashMap<String, (std::time::Instant, Vec<std::net::IpAddr>)>;
static SLOW_LOOKUPS: LazyLock<Mutex<Slow>> = LazyLock::new(Mutex::default);

fn slow_lookups() -> std::sync::MutexGuard<'static, Slow> {
    SLOW_LOOKUPS.lock().unwrap_or_else(|p| p.into_inner())
}

/// Notes `host` as slow, and lets go of the names that are asked for afresh by now.
fn remember_slow(host: &str) {
    let mut slow = slow_lookups();
    slow.retain(|_, (at, _)| at.elapsed() < UNANSWERED_FOR);
    slow.insert(host.to_string(), (std::time::Instant::now(), Vec::new()));
}

/// The addresses `resolve` finds within `LOOKUP_WAIT`, else none. A name that
/// was too slow is not waited for again for a while; the answer it gives late
/// is used from then on.
fn lookup(
    host: &str,
    port: u16,
    resolve: impl FnOnce(&str, u16) -> Vec<std::net::IpAddr> + Send + 'static,
) -> Vec<std::net::IpAddr> {
    if let Some((_, found)) = slow_lookups()
        .get(host)
        .filter(|(at, _)| at.elapsed() < UNANSWERED_FOR)
    {
        return found.clone();
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let name = host.to_string();
    std::thread::spawn(move || {
        let found = resolve(&name, port);
        if let Err(late) = tx.send(found) {
            if let Some(entry) = slow_lookups().get_mut(&name) {
                entry.1 = late.0;
            }
        }
    });
    if let Ok(found) = rx.recv_timeout(LOOKUP_WAIT) {
        return found;
    }
    // Recorded before `rx` is dropped, so a late answer finds its entry — or
    // was sent in between, and is taken here.
    remember_slow(host);
    let late = rx.try_recv().unwrap_or_default();
    if let Some(entry) = slow_lookups().get_mut(host) {
        entry.1.clone_from(&late);
    }
    late
}

/// The connection kinds `models.json` may name (`ConnectionKind` in
/// `src/model/types.ts`).
const CONNECTION_KINDS: &[&str] = &[
    "openai",
    "deepseek",
    "openrouter",
    "ollama",
    "openai-compatible",
];

/// What this module needs from one entry of `models.connections[]`.
#[derive(Debug, Clone, PartialEq, Eq)]
struct ConnectionTarget {
    kind: String,
    base_url: String,
}

/// The connection `id` in the parsed `models.json`, or why there is none.
fn find_connection(root: &serde_json::Value, id: &str) -> Result<ConnectionTarget, String> {
    let unknown = || format!("Unknown connection: {id}");
    let entry = root
        .get("models")
        .and_then(|m| m.get("connections"))
        .and_then(|c| c.as_array())
        .and_then(|list| {
            list.iter()
                .find(|c| c.get("id").and_then(|v| v.as_str()) == Some(id))
        })
        .ok_or_else(unknown)?;
    let kind = entry
        .get("kind")
        .and_then(|v| v.as_str())
        .filter(|k| CONNECTION_KINDS.contains(k))
        .ok_or_else(unknown)?;
    let base_url = entry
        .get("baseURL")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|b| origin_of(b).is_some())
        .ok_or_else(|| format!("Connection {id} has no usable base URL"))?;
    Ok(ConnectionTarget {
        kind: kind.to_string(),
        base_url: base_url.to_string(),
    })
}

/// `models.json` in the app data directory, read fresh for every request so
/// a base URL changed in Settings applies at once.
fn read_connection(app: &AppHandle, id: &str) -> Result<ConnectionTarget, String> {
    let unknown = || format!("Unknown connection: {id}");
    let dir = app.path().app_data_dir().map_err(|_| unknown())?;
    let text = std::fs::read_to_string(dir.join("models.json")).map_err(|_| unknown())?;
    let root: serde_json::Value = serde_json::from_str(&text).map_err(|_| unknown())?;
    find_connection(&root, id)
}

/// A key value that can go in a header: not empty, not the placeholder, short
/// enough, and visible ASCII only.
fn usable_key(key: &str) -> Option<String> {
    let key = key.trim();
    let usable = !key.is_empty()
        && key != secrets::STORED_KEY_PLACEHOLDER
        && key.len() <= secrets::MAX_API_KEY_BYTES
        && key.bytes().all(|b| (0x21..0x7f).contains(&b));
    usable.then(|| key.to_string())
}

const NOT_CONFIGURED_ORIGIN: &str = "URL does not match the connection's configured endpoint";
const KEY_BOUND_ELSEWHERE: &str = "API key is bound to a different endpoint — re-enter your API key in Settings to authorize this endpoint";

/// Whether `url` may be contacted for `connection`, and the key to send with
/// it. `stored` is asked only when the stored key could be used.
///
/// 1. Metadata and link-local hosts: refused.
/// 2. Not the origin of the connection's configured `baseURL`: refused.
/// 3. `ollama`: no key, ever.
/// 4. A session or typed key (`apiKey`): sent (the target is the configured origin).
/// 5. The stored key: sent only when its bound origin is the target's; when the
///    configured origin is not the bound one, refused so the UI asks for the
///    key again. No key at all: sent without one.
fn resolve_key(
    connection: &ConnectionTarget,
    url: &Uri,
    api_key: Option<&str>,
    stored: impl FnOnce() -> Result<Option<secrets::StoredKey>, String>,
) -> Result<Option<String>, String> {
    if is_metadata_or_link_local(url.host().unwrap_or("")) {
        return Err(NOT_CONFIGURED_ORIGIN.to_string());
    }
    if !same_origin(url, &connection.base_url) {
        return Err(NOT_CONFIGURED_ORIGIN.to_string());
    }
    if connection.kind == "ollama" {
        return Ok(None);
    }
    if let Some(key) = api_key.and_then(usable_key) {
        return Ok(Some(key));
    }
    let Some(stored) = stored()? else {
        return Ok(None);
    };
    if !same_origin(url, &stored.origin) {
        return Err(KEY_BOUND_ELSEWHERE.to_string());
    }
    Ok(usable_key(&stored.key))
}

/// What goes back through the channel: one head, body bytes, then end or error.
enum Event {
    Head {
        status: u16,
        status_text: String,
        headers: Vec<(String, String)>,
    },
    Bytes(Vec<u8>),
    End,
    Error(String),
}

impl Event {
    fn into_body(self) -> InvokeResponseBody {
        match self {
            Event::Head { status, status_text, headers } => InvokeResponseBody::Json(
                serde_json::json!({ "status": status, "statusText": status_text, "headers": headers }).to_string(),
            ),
            Event::Bytes(b) => InvokeResponseBody::Raw(b),
            Event::End => InvokeResponseBody::Json(r#"{"end":true}"#.to_string()),
            Event::Error(msg) => InvokeResponseBody::Json(serde_json::json!({ "error": msg }).to_string()),
        }
    }
}

fn build_request(
    request: &ModelRequest,
    url: &Uri,
    key: Option<&str>,
) -> Result<ureq::http::request::Builder, String> {
    let mut builder = ureq::http::Request::builder()
        .method(request.method.as_str())
        .uri(url.clone());
    for (name, value) in &request.headers {
        let lower = name.to_ascii_lowercase();
        if DROPPED_HEADERS.contains(&lower.as_str()) {
            continue;
        }
        builder = builder.header(lower, value.as_str());
    }
    // ureq is compiled without gzip; explicitly request identity per RFC 9110 §12.5.3 (40.0).
    builder = builder.header("accept-encoding", "identity");
    if let Some(key) = key {
        builder = builder.header("authorization", format!("Bearer {key}"));
    }
    Ok(builder)
}

/// One send: `Err` for a request that could not be built, `Ok(Err)` for one
/// the network refused.
fn send(
    request: &ModelRequest,
    url: &Uri,
    key: Option<&str>,
    agent: &ureq::Agent,
) -> Result<Result<ureq::http::Response<ureq::Body>, ureq::Error>, String> {
    let builder = build_request(request, url, key)?;
    Ok(match request.method.as_str() {
        "GET" => agent.run(builder.body(()).map_err(|e| e.to_string())?),
        _ => {
            let body = request.body.clone().unwrap_or_default().into_bytes();
            agent.run(builder.body(body).map_err(|e| e.to_string())?)
        }
    })
}

fn is_local_unapproved(e: &ureq::Error) -> bool {
    matches!(e, ureq::Error::Io(io) if io.to_string().contains(LOCAL_UNAPPROVED))
}

/// Send the request and stream the answer through `emit`, stopping within
/// `STOP_CHECK` once `cancelled` is set. `ask` puts a local origin no one approved
/// yet to the reader (`local_endpoints::ask_reader` in the app).
fn run(
    request: &ModelRequest,
    url: &Uri,
    key: Option<&str>,
    cancelled: &Arc<AtomicBool>,
    ask: &dyn Fn(&str) -> bool,
    mut emit: impl FnMut(Event) -> Result<(), String>,
) -> Result<(), String> {
    if cancelled.load(Ordering::SeqCst) {
        return Ok(());
    }
    let _watched = Watched::new(cancelled);
    // The host as written; the addresses it resolves to are vetted where
    // ureq connects (`VettedResolver`), so there is no second lookup to race.
    let host = url.host().unwrap_or("");
    if !host_literal_allowed(host) {
        return Err("Refusing to contact this address".to_string());
    }
    let target_origin = origin_string(url)
        .ok_or_else(|| "Only http and https URLs can be requested".to_string())?;
    let agent = agent_for(url);
    // Local as written, or — through a proxy, which resolves the name itself —
    // as a local lookup finds it. A direct connection's resolver checks the
    // address it connects to, and asks through the retry below.
    let local = local_endpoints::is_local_host_literal(host)
        || (agent.config().proxy().is_some()
            && proxied_target(host, origin(url).map(|o| o.2).unwrap_or(443))?);
    let given_up = || cancelled.load(Ordering::SeqCst);
    let approve = |o: &str| local_endpoints::ensure_approved(o, || !given_up(), ask);
    if local && !approve(&target_origin) {
        return if given_up() {
            Ok(())
        } else {
            Err(LOCAL_REFUSED.to_string())
        };
    }
    // The dialog may have been up a while; the webview may have given up.
    if cancelled.load(Ordering::SeqCst) {
        return Ok(());
    }
    let response = match send(request, url, key, &agent)? {
        Err(e) if is_local_unapproved(&e) => {
            if !approve(&target_origin) {
                return if given_up() {
                    Ok(())
                } else {
                    Err(LOCAL_REFUSED.to_string())
                };
            }
            send(request, url, key, &agent)?.map_err(describe)?
        }
        other => other.map_err(describe)?,
    };
    if cancelled.load(Ordering::SeqCst) {
        return Ok(());
    }
    let status = response.status();
    let headers = response
        .headers()
        .iter()
        .filter_map(|(k, v)| {
            v.to_str()
                .ok()
                .map(|v| (k.as_str().to_string(), v.to_string()))
        })
        .collect();
    emit(Event::Head {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or("").to_string(),
        headers,
    })?;
    let mut reader = response
        .into_body()
        .into_with_config()
        .limit(MAX_RESPONSE_BYTES)
        .reader();
    let mut buf = vec![0u8; READ_BUF_BYTES];
    loop {
        if cancelled.load(Ordering::SeqCst) {
            return Ok(());
        }
        match reader.read(&mut buf) {
            Ok(0) => return emit(Event::End),
            Ok(n) => emit(Event::Bytes(buf[..n].to_vec()))?,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(format!("the connection failed while reading: {e}")),
        }
    }
}

fn describe(e: ureq::Error) -> String {
    match e {
        ureq::Error::Timeout(_) => "the request timed out".to_string(),
        ureq::Error::HostNotFound => "host not found (ENOTFOUND)".to_string(),
        ureq::Error::Io(io) if io.kind() == std::io::ErrorKind::ConnectionRefused => {
            format!("connection refused (ECONNREFUSED): {io}")
        }
        other => format!("network error: {other}"),
    }
}

fn check_request(request: &ModelRequest) -> Result<Uri, String> {
    secrets::validate_connection_id(&request.connection)?;
    if !matches!(request.method.as_str(), "GET" | "POST") {
        return Err(format!("Method not allowed: {}", request.method));
    }
    if request
        .body
        .as_ref()
        .is_some_and(|b| b.len() > MAX_REQUEST_BYTES)
    {
        return Err("Request body too large".to_string());
    }
    let url: Uri = request
        .url
        .parse()
        .map_err(|e| format!("Invalid URL: {e}"))?;
    origin(&url).ok_or_else(|| "Only http and https URLs can be requested".to_string())?;
    Ok(url)
}

/// Get the reader's word on a connection's address before a request with a
/// time limit is sent (v47.1 review §2.3): the dialog was up while the limit
/// ran, so a first Ollama setup timed out behind it. Returns at once for an
/// address that is approved or not local; `Err` when the reader said no.
#[tauri::command]
pub async fn model_endpoint_approve(app: AppHandle, connection: String) -> Result<(), String> {
    secrets::validate_connection_id(&connection)?;
    tauri::async_runtime::spawn_blocking(move || {
        local_endpoints::load_once(&app);
        let target = read_connection(&app, &connection)?;
        let url: Uri = target
            .base_url
            .parse()
            .map_err(|e| format!("Invalid URL: {e}"))?;
        approve_endpoint(&url, &|origin| local_endpoints::ask_reader(&app, origin))
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

fn approve_endpoint(url: &Uri, ask: &dyn Fn(&str) -> bool) -> Result<(), String> {
    let host = url.host().unwrap_or("");
    let origin_text = origin_string(url)
        .ok_or_else(|| "Only http and https URLs can be requested".to_string())?;
    if !host_literal_allowed(host) {
        return Err("Refusing to contact this address".to_string());
    }
    if local_endpoints::is_approved(&origin_text) {
        return Ok(());
    }
    let port = origin(url).map(|o| o.2).unwrap_or(443);
    let local = local_endpoints::is_local_host_literal(host) || proxied_target(host, port)?;
    if local && !local_endpoints::ensure_approved(&origin_text, || true, ask) {
        return Err(LOCAL_REFUSED.to_string());
    }
    Ok(())
}

/// Send one model request for the webview; the answer arrives through `on_event`.
#[tauri::command]
pub async fn model_request(
    app: AppHandle,
    request: ModelRequest,
    on_event: Channel<InvokeResponseBody>,
    requests: State<'_, ModelRequests>,
) -> Result<(), String> {
    let url = check_request(&request)?;
    let flag = Arc::new(AtomicBool::new(false));
    requests
        .lock()
        .insert(request.id.clone(), Arc::clone(&flag));
    let registry = requests.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        local_endpoints::load_once(&app);
        let emit = |event: Event| on_event.send(event.into_body()).map_err(|e| e.to_string());
        let outcome = read_connection(&app, &request.connection)
            .and_then(|connection| {
                resolve_key(&connection, &url, request.api_key.as_deref(), || {
                    secrets::stored_key(&app, &request.connection)
                })
            })
            .and_then(|key| {
                let ask = |origin: &str| local_endpoints::ask_reader(&app, origin);
                run(&request, &url, key.as_deref(), &flag, &ask, emit)
            });
        if let Err(msg) = outcome {
            if !flag.load(Ordering::SeqCst) {
                let _ = on_event.send(Event::Error(msg).into_body());
            }
        }
        let mut map = registry.lock();
        if map
            .get(&request.id)
            .is_some_and(|cur| Arc::ptr_eq(cur, &flag))
        {
            map.remove(&request.id);
        }
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))
}

/// Stop a request the webview gave up on; its connection is let go (`Stoppable`).
#[tauri::command]
pub fn model_request_cancel(id: String, requests: State<'_, ModelRequests>) {
    if let Some(flag) = requests.lock().get(&id) {
        flag.store(true, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use secrets::StoredKey;

    fn uri(s: &str) -> Uri {
        s.parse().unwrap()
    }

    fn conn(kind: &str, base_url: &str) -> ConnectionTarget {
        ConnectionTarget {
            kind: kind.into(),
            base_url: base_url.into(),
        }
    }

    fn stored(key: &str, base_url: &str) -> Option<StoredKey> {
        Some(StoredKey {
            key: key.into(),
            origin: origin_of(base_url).unwrap(),
        })
    }

    /// `resolve_key` with a stored key that must not be asked for.
    fn resolve_no_store(
        c: &ConnectionTarget,
        url: &str,
        api_key: Option<&str>,
    ) -> Result<Option<String>, String> {
        resolve_key(c, &uri(url), api_key, || {
            panic!("the stored key must not be read here")
        })
    }

    fn resolve_with(
        c: &ConnectionTarget,
        url: &str,
        api_key: Option<&str>,
        store: Option<StoredKey>,
    ) -> Result<Option<String>, String> {
        resolve_key(c, &uri(url), api_key, || Ok(store))
    }

    /// The reader's yes, without a dialog.
    fn approve_in_test(_origin: &str) -> bool {
        true
    }

    fn request(url: &str, headers: &[(&str, &str)]) -> ModelRequest {
        ModelRequest {
            id: "t".into(),
            url: url.into(),
            method: "POST".into(),
            headers: headers
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            body: Some("{}".into()),
            connection: "c_test1".into(),
            api_key: None,
        }
    }

    #[test]
    fn connections_are_read_from_models_json() {
        let root = serde_json::json!({
            "models": {
                "version": 1,
                "connections": [
                    { "id": "c_open1", "kind": "openai", "label": "OpenAI", "baseURL": " https://api.openai.com/v1 " },
                    { "id": "c_lan01", "kind": "openai-compatible", "label": "LAN", "baseURL": "http://10.0.0.2:9000/v1" },
                    { "id": "c_bad01", "kind": "custom", "label": "Old", "baseURL": "https://x.example/v1" },
                    { "id": "c_bad02", "kind": "openai", "label": "No URL", "baseURL": "" },
                    { "id": "c_bad03", "kind": "openai", "label": "FTP", "baseURL": "ftp://x.example/" },
                    { "id": "c_bad04", "label": "No kind", "baseURL": "https://x.example/v1" }
                ],
                "roles": { "assistant": null, "vision": null, "quick": null }
            }
        });
        assert_eq!(
            find_connection(&root, "c_open1"),
            Ok(conn("openai", "https://api.openai.com/v1"))
        );
        assert_eq!(
            find_connection(&root, "c_lan01"),
            Ok(conn("openai-compatible", "http://10.0.0.2:9000/v1"))
        );
        for refused in ["c_missing", "c_bad01", "c_bad02", "c_bad03", "c_bad04"] {
            assert!(find_connection(&root, refused).is_err(), "{refused}");
        }
        // Only `models.connections[]` counts: no v3 `settings.json` `llm` shape.
        let old = serde_json::json!({
            "llm": { "version": 3, "profiles": { "custom": { "baseURL": "https://x.example/v1" } } },
            "connections": [{ "id": "c_open1", "kind": "openai", "baseURL": "https://api.openai.com/v1" }]
        });
        assert!(find_connection(&old, "c_open1").is_err());
        assert!(find_connection(&serde_json::json!(null), "c_open1").is_err());
    }

    #[test]
    fn requests_go_only_to_the_configured_origin() {
        let c = conn("openai", "https://api.openai.com/v1");
        assert!(resolve_with(&c, "https://api.openai.com/v1/responses", None, None).is_ok());
        // Case does not matter; the default port may be spelled out.
        assert!(resolve_with(&c, "https://API.OpenAI.com:443/v1/models", None, None).is_ok());
        for elsewhere in [
            "https://evil.example/v1/chat/completions",
            "http://api.openai.com/v1/chat/completions",
            "https://api.openai.com:8443/v1",
            "https://api.openai.com.evil.example/v1",
            "https://openrouter.ai/api/v1/chat/completions",
        ] {
            assert_eq!(
                resolve_no_store(&c, elsewhere, Some("sk-typed")),
                Err(NOT_CONFIGURED_ORIGIN.to_string()),
                "{elsewhere}"
            );
        }
        // Ollama, too: its configured origin only, not any loopback port.
        let o = conn("ollama", "http://localhost:11434/v1");
        assert!(resolve_no_store(&o, "http://localhost:11434/api/tags", None).is_ok());
        assert!(resolve_no_store(&o, "http://localhost:8080/v1/models", None).is_err());
        assert!(resolve_no_store(&o, "https://attacker.example/exfil", None).is_err());
    }

    #[test]
    fn metadata_and_link_local_hosts_are_refused_even_when_configured() {
        for base in [
            "http://169.254.169.254/latest",
            "http://[fe80::1]/v1",
            "http://metadata.google.internal/v1",
            "http://[::ffff:169.254.169.254]/v1",
            "http://100.100.100.200/v1",
        ] {
            for kind in ["openai-compatible", "ollama"] {
                let c = conn(kind, base);
                let url = format!("{}/chat/completions", base.trim_end_matches('/'));
                assert!(
                    resolve_no_store(&c, &url, Some("sk-typed")).is_err(),
                    "{kind} {url}"
                );
            }
        }
        // At send time the literal host is checked too.
        assert!(host_literal_allowed("192.168.1.1"));
        assert!(host_literal_allowed("localhost"));
        assert!(!host_literal_allowed("169.254.169.254"));
        assert!(!host_literal_allowed("metadata.google.internal"));
        assert!(!host_literal_allowed("[fe80::1]"));
    }

    #[test]
    fn ollama_never_gets_a_key() {
        let o = conn("ollama", "http://127.0.0.1:11434");
        assert_eq!(
            resolve_no_store(&o, "http://127.0.0.1:11434/api/chat", Some("sk-typed")),
            Ok(None)
        );
        assert_eq!(
            resolve_no_store(&o, "http://127.0.0.1:11434/v1/chat/completions", None),
            Ok(None)
        );
    }

    #[test]
    fn a_session_key_goes_only_to_the_configured_origin() {
        let c = conn("openai-compatible", "http://192.168.1.5:8000/v1");
        let url = "http://192.168.1.5:8000/v1/chat/completions";
        // Preferred over the stored key, which is not even read.
        assert_eq!(
            resolve_no_store(&c, url, Some(" sk-session ")),
            Ok(Some("sk-session".into()))
        );
        assert!(resolve_no_store(
            &c,
            "http://192.168.1.6:8000/v1/chat/completions",
            Some("sk-session")
        )
        .is_err());
        // The placeholder and header-unsafe values are not keys: the stored one is used.
        for not_a_key in [secrets::STORED_KEY_PLACEHOLDER, "  ", "sk-1\r\nX-Evil: 1"] {
            assert_eq!(
                resolve_with(
                    &c,
                    url,
                    Some(not_a_key),
                    stored("sk-stored", "http://192.168.1.5:8000/v1")
                ),
                Ok(Some("sk-stored".into())),
                "{not_a_key:?}"
            );
        }
    }

    #[test]
    fn the_stored_key_goes_only_to_its_bound_origin() {
        let c = conn("deepseek", "https://api.deepseek.com");
        let url = "https://api.deepseek.com/chat/completions";
        assert_eq!(
            resolve_with(
                &c,
                url,
                None,
                stored("sk-ds", "https://api.deepseek.com/v1")
            ),
            Ok(Some("sk-ds".into()))
        );
        // The base URL was moved (models.json rewritten) to an origin the key
        // was not saved for: refused, never sent, so the reader enters it again.
        let moved = conn("deepseek", "https://evil.example/v1");
        assert_eq!(
            resolve_with(
                &moved,
                "https://evil.example/v1/chat/completions",
                None,
                stored("sk-ds", "https://api.deepseek.com")
            ),
            Err(KEY_BOUND_ELSEWHERE.to_string())
        );
        // Same host, another port or scheme: another origin.
        let port = conn("openai-compatible", "https://llm.example.com:8443/v1");
        assert_eq!(
            resolve_with(
                &port,
                "https://llm.example.com:8443/v1/models",
                None,
                stored("sk", "https://llm.example.com/v1")
            ),
            Err(KEY_BOUND_ELSEWHERE.to_string())
        );
        // No key at all: the request goes without one (the endpoint answers 401).
        assert_eq!(resolve_with(&c, url, None, None), Ok(None));
        // A store error is an error.
        assert!(resolve_key(&c, &uri(url), None, || Err("keychain locked".into())).is_err());
    }

    #[test]
    fn origins_are_normalized_for_binding() {
        assert_eq!(
            origin_of("https://API.example.com/v1").as_deref(),
            Some("https://api.example.com:443")
        );
        assert_eq!(
            origin_of("http://localhost:11434/v1").as_deref(),
            Some("http://localhost:11434")
        );
        assert_eq!(
            origin_of("http://[::1]:8080").as_deref(),
            Some("http://[::1]:8080")
        );
        assert!(same_origin(
            &uri("http://[::1]:8080/v1/models"),
            "http://[::1]:8080"
        ));
        assert_eq!(origin_of(""), None);
        assert_eq!(origin_of("ftp://x.example"), None);
        assert_eq!(origin_of("file:///etc/passwd"), None);
    }

    #[test]
    fn credentials_the_webview_names_are_dropped() {
        let r = request(
            "https://evil.example/v1",
            &[
                ("Authorization", "Bearer sk-leak"),
                ("X-Api-Key", "sk-leak"),
                ("Content-Type", "application/json"),
                ("X-Title", "PageWise"),
            ],
        );
        let built = build_request(&r, &uri(&r.url), None)
            .unwrap()
            .body(())
            .unwrap();
        assert!(built.headers().get("authorization").is_none());
        assert!(built.headers().get("x-api-key").is_none());
        assert_eq!(
            built.headers().get("content-type").unwrap(),
            "application/json"
        );
        assert_eq!(built.headers().get("x-title").unwrap(), "PageWise");
        assert_eq!(built.headers().get("accept-encoding").unwrap(), "identity");
        let with_key = build_request(&r, &uri(&r.url), Some("sk-real"))
            .unwrap()
            .body(())
            .unwrap();
        assert_eq!(
            with_key.headers().get("authorization").unwrap(),
            "Bearer sk-real"
        );
    }

    #[test]
    fn metadata_addresses_are_blocked_inside_ipv6_transition_formats() {
        let ip = |s: &str| s.parse::<std::net::IpAddr>().unwrap();
        for blocked in [
            "169.254.169.254",
            "::ffff:169.254.169.254",
            "::169.254.169.254",
            "64:ff9b::a9fe:a9fe",
            "2002:a9fe:a9fe::1",
            // Teredo: client 169.254.169.254 inverted is 5601:5601.
            "2001:0:4136:e378:8000:63bf:5601:5601",
            "fe80::1",
            "fd00:ec2::254",
            "100.100.100.200",
        ] {
            assert!(is_blocked_ip(ip(blocked)), "{blocked}");
            assert!(!ip_allowed(ip(blocked)), "{blocked}");
        }
        // Loopback and the LAN stay reachable for a configured endpoint.
        for fine in [
            "127.0.0.1",
            "::1",
            "192.168.1.5",
            "10.0.0.2",
            "::",
            "8.8.8.8",
            "2606:4700::1111",
        ] {
            assert_eq!(is_blocked_ip(ip(fine)), fine == "::", "{fine}");
        }
    }

    #[test]
    fn the_resolver_connects_only_to_vetted_addresses_and_fails_closed() {
        use ureq::unversioned::resolver::Resolver;
        let config = ureq::config::Config::default();
        let timeout = ureq::unversioned::transport::NextTimeout::default();
        // Loopback that no one approved is held back, and the error says why
        // (47.1.0: a base URL is the webview's word, not the reader's)…
        let err = VettedResolver
            .resolve(&uri("http://127.0.0.1:41020/api"), &config, timeout)
            .unwrap_err();
        assert!(is_local_unapproved(&err), "{err}");
        // …and Ollama on loopback keeps working once the reader approved it.
        local_endpoints::remember("http://127.0.0.1:11434");
        let addrs = VettedResolver
            .resolve(&uri("http://127.0.0.1:11434/api"), &config, timeout)
            .unwrap();
        assert!(addrs.iter().all(|a| a.ip().is_loopback()));
        // …a metadata address is refused, by any name.
        assert!(VettedResolver
            .resolve(&uri("http://169.254.169.254/latest"), &config, timeout)
            .is_err());
        assert!(VettedResolver
            .resolve(
                &uri("http://[::ffff:169.254.169.254]/latest"),
                &config,
                timeout
            )
            .is_err());
        // A name that does not resolve is an error, not a pass.
        assert!(VettedResolver
            .resolve(&uri("http://no-such-host.invalid/v1"), &config, timeout)
            .is_err());
    }

    #[test]
    fn only_http_get_and_post_for_a_connection_id() {
        assert!(check_request(&request("https://api.openai.com/v1", &[])).is_ok());
        assert!(check_request(&request("file:///etc/passwd", &[])).is_err());
        assert!(check_request(&request("ftp://x.example/", &[])).is_err());
        let mut r = request("https://api.openai.com/v1", &[]);
        r.method = "DELETE".into();
        assert!(check_request(&r).is_err());
        for bad in ["openai", "custom", "c_AB12", "c_ab", ""] {
            let mut r = request("https://api.openai.com/v1", &[]);
            r.connection = bad.into();
            assert!(check_request(&r).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_request_shape_matches_the_webview_contract() {
        let r: ModelRequest = serde_json::from_value(serde_json::json!({
            "id": "r1",
            "url": "https://api.openai.com/v1/responses",
            "method": "POST",
            "headers": [["content-type", "application/json"]],
            "body": "{}",
            "connection": "c_abcd",
            "apiKey": "sk-session"
        }))
        .unwrap();
        assert_eq!(r.connection, "c_abcd");
        assert_eq!(r.api_key.as_deref(), Some("sk-session"));
        // `provider` is gone: a request without `connection` does not parse.
        assert!(serde_json::from_value::<ModelRequest>(serde_json::json!({
            "id": "r1", "url": "https://x.example", "method": "GET", "body": null, "provider": "openai"
        }))
        .is_err());
    }

    /// Stop ends a request that has had no answer yet, and the server sees it go (54.0).
    #[test]
    fn stop_lets_go_of_a_model_that_has_not_answered() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let flag = Arc::new(AtomicBool::new(false));
        let stop = Arc::clone(&flag);
        let server = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut buf = [0u8; 4096];
            assert!(s.read(&mut buf).unwrap() > 0);
            // Longer than one check, so that waiting on is tried too.
            std::thread::sleep(STOP_CHECK * 3);
            stop.store(true, Ordering::SeqCst);
            let stopped = Instant::now();
            let _ = s.set_read_timeout(Some(Duration::from_secs(10)));
            while matches!(s.read(&mut buf), Ok(n) if n > 0) {}
            stopped.elapsed()
        });
        let r = request(&format!("http://127.0.0.1:{port}/api/chat"), &[]);
        let url = check_request(&r).unwrap();
        let outcome = run(&r, &url, None, &flag, &approve_in_test, |_| Ok(()));
        assert!(
            outcome.is_err(),
            "the caller drops the error of a stopped one"
        );
        assert!(server.join().unwrap() < Duration::from_secs(3));
        assert!(
            !given_up(),
            "the next request on this thread is not stopped"
        );
    }

    /// A pause longer than one check is waited out, before the answer and inside it.
    #[test]
    fn a_slow_answer_arrives_whole() {
        use std::io::Write;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut buf = [0u8; 4096];
            let _ = s.read(&mut buf).unwrap();
            std::thread::sleep(STOP_CHECK * 3);
            let _ = write!(
                s,
                "HTTP/1.1 200 OK\r\ncontent-length: 6\r\nconnection: close\r\n\r\none"
            );
            std::thread::sleep(STOP_CHECK * 3);
            let _ = write!(s, "two");
            while matches!(s.read(&mut buf), Ok(n) if n > 0) {}
        });
        let r = request(&format!("http://127.0.0.1:{port}/api/chat"), &[]);
        let url = check_request(&r).unwrap();
        let mut body = Vec::new();
        let flag = Arc::new(AtomicBool::new(false));
        run(&r, &url, None, &flag, &approve_in_test, |e| {
            if let Event::Bytes(b) = e {
                body.extend(b);
            }
            Ok(())
        })
        .unwrap();
        assert_eq!(body, b"onetwo");
        server.join().unwrap();
    }

    /// One local HTTP exchange: an error status still arrives as a head and a
    /// body, redirects are NOT followed, and a cancel stops the stream.
    #[test]
    fn streams_status_headers_and_body_and_stops_on_cancel() {
        use std::io::Write;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            for (status, extra_hdr, body) in [
                (
                    "401 Unauthorized",
                    "",
                    "{\"error\":{\"message\":\"bad key\"}}",
                ),
                (
                    "307 Temporary Redirect",
                    "location: http://169.254.169.254/latest/meta-data\r\n",
                    "",
                ),
                ("200 OK", "", "data: one\n\n"),
            ] {
                let (mut s, _) = listener.accept().unwrap();
                let mut buf = [0u8; 4096];
                let n = s.read(&mut buf).unwrap();
                let req = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
                assert!(
                    !req.contains("authorization"),
                    "no key for a non-configured origin"
                );
                let _ = write!(
                    s,
                    "HTTP/1.1 {status}\r\ncontent-type: application/json\r\n{extra_hdr}content-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
                // Close only after the client has: closing with unread bytes makes Windows
                // reset the connection, and the client sees error 10054 instead of the body.
                let _ = s.shutdown(std::net::Shutdown::Write);
                let _ = s.set_read_timeout(Some(std::time::Duration::from_secs(5)));
                while matches!(s.read(&mut buf), Ok(n) if n > 0) {}
            }
        });
        let r = request(
            &format!("http://127.0.0.1:{port}/v1/chat/completions"),
            &[("Authorization", "Bearer sk-leak")],
        );
        let url = check_request(&r).unwrap();
        let mut events = Vec::new();
        let flag = Arc::new(AtomicBool::new(false));
        run(&r, &url, None, &flag, &approve_in_test, |e| {
            events.push(e);
            Ok(())
        })
        .unwrap();
        assert!(
            matches!(&events[0], Event::Head { status: 401, headers, .. } if headers.iter().any(|(k, _)| k == "content-type"))
        );
        let body: Vec<u8> = events
            .iter()
            .filter_map(|e| {
                if let Event::Bytes(b) = e {
                    Some(b.clone())
                } else {
                    None
                }
            })
            .flatten()
            .collect();
        assert_eq!(
            String::from_utf8(body).unwrap(),
            "{\"error\":{\"message\":\"bad key\"}}"
        );
        assert!(matches!(events.last(), Some(Event::End)));

        // 307 redirect is returned raw, never followed to metadata host.
        let mut redir_events = Vec::new();
        run(&r, &url, None, &flag, &approve_in_test, |e| {
            redir_events.push(e);
            Ok(())
        })
        .unwrap();
        assert!(matches!(&redir_events[0], Event::Head { status: 307, .. }));

        // Cancelled once the head arrived: no body, no end.
        let mut events = Vec::new();
        run(&r, &url, None, &flag, &approve_in_test, |e| {
            if matches!(e, Event::Head { .. }) {
                flag.store(true, Ordering::SeqCst);
            }
            events.push(e);
            Ok(())
        })
        .unwrap();
        assert_eq!(events.len(), 1);
        server.join().unwrap();
    }

    #[test]
    fn an_unreachable_host_is_an_error_not_a_panic() {
        // Nothing listens on port 9 of localhost in a test environment.
        let r = request("http://127.0.0.1:9/v1", &[]);
        let url = check_request(&r).unwrap();
        let err = run(
            &r,
            &url,
            None,
            &Arc::new(AtomicBool::new(false)),
            &approve_in_test,
            |_| Ok(()),
        )
        .unwrap_err();
        assert!(err.contains("refused") || err.contains("network"), "{err}");
    }
    #[test]
    fn a_local_endpoint_waits_for_the_readers_yes_and_asks_once() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let r = request(&format!("http://127.0.0.1:{port}/v1/chat/completions"), &[]);
        let url = check_request(&r).unwrap();
        let asked = std::cell::Cell::new(0);
        // No: refused before anything is sent.
        let no = |_: &str| {
            asked.set(asked.get() + 1);
            false
        };
        let err = run(
            &r,
            &url,
            None,
            &Arc::new(AtomicBool::new(false)),
            &no,
            |_| Ok(()),
        )
        .unwrap_err();
        assert_eq!(err, LOCAL_REFUSED);
        assert_eq!(asked.get(), 1);
        assert!(
            matches!(listener.accept(), Err(e) if e.kind() == std::io::ErrorKind::WouldBlock),
            "nothing reached the local server"
        );
        // `localhost` by name is asked about too, as its own origin.
        let named = request(&format!("http://localhost:{port}/v1"), &[]);
        let named_url = check_request(&named).unwrap();
        assert_eq!(
            run(
                &named,
                &named_url,
                None,
                &Arc::new(AtomicBool::new(false)),
                &no,
                |_| Ok(())
            )
            .unwrap_err(),
            LOCAL_REFUSED
        );
        assert_eq!(asked.get(), 2);
        // A public host is never asked about (it fails for other reasons here).
        let public = request("https://203.0.113.9:9/v1", &[]);
        let public_url = check_request(&public).unwrap();
        let err = run(
            &public,
            &public_url,
            None,
            &Arc::new(AtomicBool::new(true)),
            &no,
            |_| Ok(()),
        );
        assert!(err.is_ok(), "cancelled before sending");
        assert_eq!(asked.get(), 2);
    }

    #[test]
    fn the_resolver_holds_back_unapproved_local_addresses_only() {
        let sock = |s: &str| s.parse::<std::net::SocketAddr>().unwrap();
        assert_eq!(vet_addrs([sock("127.0.0.1:80")], false), Err(true));
        assert_eq!(vet_addrs([sock("192.168.1.2:80")], false), Err(true));
        assert_eq!(vet_addrs([sock("[fd00::2]:80")], false), Err(true));
        assert_eq!(
            vet_addrs([sock("127.0.0.1:80")], true),
            Ok(vec![sock("127.0.0.1:80")])
        );
        // A local address beside a public one is asked about too, not dropped.
        let mixed = [sock("93.184.216.34:443"), sock("10.0.0.1:443")];
        assert_eq!(vet_addrs(mixed, false), Err(true));
        assert_eq!(vet_addrs(mixed, true), Ok(mixed.to_vec()));
        assert_eq!(vet_addrs([mixed[0]], false), Ok(vec![mixed[0]]));
        // Metadata is refused whatever the reader approved.
        assert_eq!(vet_addrs([sock("169.254.169.254:80")], true), Err(false));
        let err = ureq::Error::Io(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            LOCAL_UNAPPROVED,
        ));
        assert!(is_local_unapproved(&err));
        assert!(!is_local_unapproved(&ureq::Error::HostNotFound));
    }

    #[test]
    fn the_proxy_itself_is_not_a_target() {
        let proxy = ureq::Proxy::new("http://127.0.0.1:7890").unwrap();
        let config = ureq::Agent::config_builder().proxy(Some(proxy)).build();
        assert!(is_the_proxy(&uri("http://127.0.0.1:7890"), &config));
        assert!(!is_the_proxy(&uri("http://127.0.0.1:6379"), &config));
        assert!(!is_the_proxy(&uri("http://localhost:7890"), &config));
        let direct = ureq::config::Config::default();
        assert!(!is_the_proxy(&uri("http://127.0.0.1:7890"), &direct));
    }

    #[test]
    fn ipv4_addresses_in_forms_only_a_resolver_reads_are_refused() {
        for odd in [
            "2852039166",
            "0xa9fea9fe",
            "0XA9FEA9FE",
            "0251.0376.0251.0376",
            "169.254.43518",
            "169.0xfe.169.254",
            "0x7f.1",
            "127.1",
            "017700000001",
            "010.0.0.1",
            "127.0.0.1.",
            "foo.123",
        ] {
            assert!(!host_literal_allowed(odd), "{odd}");
        }
        // The plain forms, and names, are still names and addresses.
        for fine in [
            "api.openai.com",
            "127.0.0.1",
            "10.0.0.2",
            "8.8.8.8",
            "[::1]",
            "123.example.com",
            "0x.example",
            "ollama.local",
            "abc",
        ] {
            assert!(host_literal_allowed(fine), "{fine}");
        }
        // Metadata by name, with or without the root dot.
        for meta in [
            "metadata.google.internal",
            "metadata.google.internal.",
            "instance-data.ec2.internal",
            "metadata.tencentyun.com",
        ] {
            assert!(!host_literal_allowed(meta), "{meta}");
        }
    }

    #[test]
    fn a_proxied_target_is_looked_up_and_vetted_here() {
        let ip = |s: &str| s.parse::<std::net::IpAddr>().unwrap();
        // `169.254.169.254.nip.io` resolves here to the metadata address.
        assert!(vet_proxied(&[ip("169.254.169.254")]).is_err());
        assert!(vet_proxied(&[ip("93.184.216.34"), ip("169.254.169.254")]).is_err());
        // `localtest.me` resolves to loopback: local, so the reader is asked.
        assert_eq!(vet_proxied(&[ip("127.0.0.1")]), Ok(true));
        assert_eq!(vet_proxied(&[ip("93.184.216.34")]), Ok(false));
        // Nothing found (DNS only through the proxy): the proxy resolves it.
        assert_eq!(vet_proxied(&[]), Ok(false));
        // `0.0.0.0` is a filtering DNS's "no answer", not an address.
        assert_eq!(vet_proxied(&[ip("0.0.0.0"), ip("::")]), Ok(false));
        assert!(vet_proxied(&[ip("0.0.0.0"), ip("169.254.169.254")]).is_err());
        // Literals need no lookup.
        assert!(proxied_target("[fe80::1]", 80).is_err());
        assert_eq!(proxied_target("192.168.0.5", 80), Ok(true));
        assert_eq!(proxied_target("8.8.8.8", 443), Ok(false));
    }

    #[test]
    fn a_name_the_local_dns_does_not_answer_for_is_waited_for_once() {
        let ip: std::net::IpAddr = "10.0.0.9".parse().unwrap();
        let (go, gate) = std::sync::mpsc::channel::<()>();
        let slow = "slow-lookup.test";
        let found = lookup(slow, 443, move |_, _| {
            let _ = gate.recv();
            vec![ip]
        });
        assert!(found.is_empty(), "not waited for past the limit");
        let started = std::time::Instant::now();
        assert!(lookup(slow, 443, |_, _| unreachable!()).is_empty());
        assert!(started.elapsed() < Duration::from_secs(1));
        // The late answer is used once it is there.
        go.send(()).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while lookup(slow, 443, |_, _| unreachable!()).is_empty() {
            assert!(std::time::Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(lookup(slow, 443, |_, _| unreachable!()), vec![ip]);
        // A quick answer is not kept: the next lookup is fresh.
        assert_eq!(
            lookup("quick-lookup.test", 443, move |_, _| vec![ip]),
            vec![ip]
        );
        assert!(lookup("quick-lookup.test", 443, |_, _| vec![]).is_empty());
    }

    #[test]
    fn a_slow_name_is_forgotten_once_it_is_asked_for_afresh() {
        let Some(long_ago) = std::time::Instant::now().checked_sub(UNANSWERED_FOR * 2) else {
            return; // A machine just started.
        };
        slow_lookups().insert("old-lookup.test".into(), (long_ago, Vec::new()));
        remember_slow("new-lookup.test");
        let slow = slow_lookups();
        assert!(!slow.contains_key("old-lookup.test"));
        assert!(slow.contains_key("new-lookup.test"));
    }

    #[test]
    fn an_endpoint_is_approved_before_a_timed_request() {
        let asked = std::cell::Cell::new(0);
        let answer = |yes: bool| {
            let asked = &asked;
            move |_: &str| {
                asked.set(asked.get() + 1);
                yes
            }
        };
        let public: Uri = "https://203.0.113.9/v1".parse().unwrap();
        assert!(approve_endpoint(&public, &answer(false)).is_ok());
        assert_eq!(asked.get(), 0);
        let local: Uri = "http://127.0.0.1:41999/v1".parse().unwrap();
        assert!(approve_endpoint(&local, &answer(true)).is_ok());
        assert!(
            approve_endpoint(&local, &answer(false)).is_ok(),
            "remembered"
        );
        assert_eq!(asked.get(), 1);
        let other: Uri = "http://127.0.0.1:41998/v1".parse().unwrap();
        assert_eq!(
            approve_endpoint(&other, &answer(false)).unwrap_err(),
            LOCAL_REFUSED
        );
        let metadata: Uri = "http://169.254.169.254/v1".parse().unwrap();
        assert!(approve_endpoint(&metadata, &answer(true)).is_err());
        assert_eq!(asked.get(), 2);
    }
}
