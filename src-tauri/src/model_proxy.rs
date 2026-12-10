//! Model requests, sent from Rust so the API key never reaches the webview (39.0).
//!
//! Until 39.0 the webview fetched the provider itself: `get_api_key` handed it
//! the key, the AI SDK put it in a header, and the CSP allowed `https:` to
//! anywhere. A script that ran in the page could read the key and send it to
//! any host. Now the webview hands this module the request it would have sent,
//! without credentials, and:
//!
//!   - the key is looked up here (the OS store, or the plaintext mirror in
//!     `settings.json` where the store refused it), and added only when the
//!     URL's origin is the configured base URL's for that provider — the
//!     built-in endpoint, or the endpoint the reader set in Settings. Any other
//!     URL gets no key. Ollama never gets one;
//!   - credential headers the webview sent are dropped first, so nothing it
//!     names reaches a host the key is not for (a key the reader has typed but
//!     not saved yet is passed separately and goes only to the request it
//!     came with: the page holds it already, and a new custom endpoint has no
//!     saved address to check it against);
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

use std::collections::HashMap;
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use serde::Deserialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};
use ureq::http::Uri;

use crate::secrets;

/// One read of the response may wait this long. Long enough for a model that
/// thinks before its first byte (90s `firstChunkMs` + margin); the webview's
/// own deadlines (`agent-timeouts.ts`) cancel well before it.
const READ_TIMEOUT: Duration = Duration::from_secs(120);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// A model response is text; anything past this is not one.
const MAX_RESPONSE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_REQUEST_BYTES: usize = 64 * 1024 * 1024;
/// Unsaved typed-key connection tests may only send tiny LLM probe payloads
/// and receive small responses (blocks arbitrary 64 MiB SSRF/exfiltration, 41.0).
const MAX_PROBE_REQUEST_BYTES: usize = 16 * 1024;
const MAX_PROBE_RESPONSE_BYTES: u64 = 1024 * 1024;
const READ_BUF_BYTES: usize = 16 * 1024;

/// The endpoints the built-in providers use when the reader has not set one
/// (`PROVIDER_PRESETS` in `src/lib/types.ts`). Ollama is absent: it takes no key.
fn preset_base_url(provider: &str) -> Option<&'static str> {
    match provider {
        "openai" => Some("https://api.openai.com/v1"),
        "deepseek" => Some("https://api.deepseek.com"),
        "openrouter" => Some("https://openrouter.ai/api/v1"),
        _ => None,
    }
}

const KNOWN_PROVIDERS: &[&str] = &["openai", "deepseek", "openrouter", "ollama", "custom"];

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

/// Which addresses a connection may go to (43).
///
/// The addresses are vetted where ureq resolves them — in the agent's own
/// resolver — so the address checked is the address connected to. Until 43 a
/// separate lookup was checked first and ureq looked the name up again, which
/// a DNS answer that changed in between (rebinding) walked straight past; and
/// a failed check-lookup let the request through.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum IpPolicy {
    /// Everything but link-local and cloud-metadata addresses. The reader's
    /// configured endpoint may be loopback or on the LAN (Ollama, LM Studio, a
    /// self-hosted gateway), so those stay reachable.
    NoMetadata,
    /// Public addresses only: an unsaved connection-test probe, whose host the
    /// webview names freely, must not reach the reader's machine or LAN.
    PublicOnly,
}

impl IpPolicy {
    fn allows(self, ip: std::net::IpAddr) -> bool {
        match self {
            IpPolicy::NoMetadata => !is_blocked_ip(ip),
            IpPolicy::PublicOnly => !is_blocked_ip(ip) && !is_non_public_ip(ip),
        }
    }
}

/// ureq's own resolver, keeping only the addresses `policy` allows; none left
/// is an error (fail closed), as is a failed lookup.
///
/// With a proxy configured ureq does not resolve the target at all — the proxy
/// does — and only the proxy's own address comes through here (it is
/// typically loopback, which `NoMetadata` allows). That avoids a local lookup
/// that could stall or leak the name where DNS is only reachable through the
/// proxy.
#[derive(Debug)]
struct VettedResolver {
    policy: IpPolicy,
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
        let mut kept = self.empty();
        for addr in found.iter().filter(|a| self.policy.allows(a.ip())) {
            kept.push(*addr);
        }
        if kept.is_empty() {
            return Err(ureq::Error::Io(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "refusing to connect: the host resolves only to addresses PageWise does not contact",
            )));
        }
        Ok(kept)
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
static DIRECT: LazyLock<ureq::Agent> = LazyLock::new(|| agent_with(None, IpPolicy::NoMetadata));
/// Direct, for connection-test probes: public addresses only.
static DIRECT_PUBLIC: LazyLock<ureq::Agent> =
    LazyLock::new(|| agent_with(None, IpPolicy::PublicOnly));

fn direct(policy: IpPolicy) -> ureq::Agent {
    match policy {
        IpPolicy::NoMetadata => DIRECT.clone(),
        IpPolicy::PublicOnly => DIRECT_PUBLIC.clone(),
    }
}

/// The agent for `url`: direct for loopback and bypassed hosts, else through
/// the configured proxy.
fn agent_for(url: &Uri, policy: IpPolicy) -> ureq::Agent {
    let host = url.host().unwrap_or("");
    if crate::system_proxy::is_loopback(host) {
        return direct(policy);
    }
    {
        let cache = PROXY_CACHE.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(c) = cache.as_ref() {
            if c.checked_at.elapsed() < PROXY_REFRESH_EVERY {
                if crate::system_proxy::is_bypassed(host, &c.bypass) {
                    return direct(policy);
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
                agent_with(resolved.proxy, IpPolicy::NoMetadata)
            } else {
                DIRECT.clone()
            },
            bypass: resolved.bypass,
        });
    }
    if let Some(c) = cache.as_ref() {
        if crate::system_proxy::is_bypassed(host, &c.bypass) {
            return direct(policy);
        }
        if c.agent.config().proxy().is_some() {
            return c.agent.clone();
        }
    }
    direct(policy)
}

fn agent_with(proxy: Option<ureq::Proxy>, policy: IpPolicy) -> ureq::Agent {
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
        ureq::unversioned::transport::DefaultConnector::new(),
        VettedResolver { policy },
    )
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
    provider: String,
    /// A key the reader typed and has not saved (a connection test), or the
    /// plaintext mirror the webview already holds. Never the stored key.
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

/// Whether the stored key for `provider` may go to `url` (40.0):
/// - `ollama` never gets a key;
/// - built-in providers (`openai`, `deepseek`, `openrouter`) allow either the
///   origin explicitly bound in the Rust-only vault (`bound_base`) or the
///   built-in official preset when no custom origin was bound in the vault;
/// - `custom` allows only its vault-bound origin.
///
/// An attacker rewriting `settings.json` can never redirect a stored key.
fn key_allowed_for(url: &Uri, provider: &str, bound_base: Option<&str>) -> bool {
    if provider == "ollama" {
        return false;
    }
    let base = bound_base
        .map(str::trim)
        .filter(|b| !b.is_empty())
        .or_else(|| preset_base_url(provider));
    let Some(base) = base else { return false };
    same_origin(url, base)
}

/// The IPv4 address an IPv6 address carries, for the transition formats that
/// route to it: IPv4-mapped `::ffff:a.b.c.d`, IPv4-compatible `::a.b.c.d`
/// (deprecated, still parsed by stacks), NAT64 `64:ff9b::/96`, 6to4
/// `2002:aabb:ccdd::/16` and Teredo `2001:0::/32` (client address inverted in
/// the last 32 bits). `::` and `::1` are themselves, not IPv4.
fn embedded_ipv4(v6: std::net::Ipv6Addr) -> Option<std::net::Ipv4Addr> {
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

/// Loopback, private (RFC 1918, CGNAT, ULA), link-local, broadcast,
/// multicast, documentation and other non-routable addresses — anything that
/// is not plainly a host on the public internet (43).
fn is_non_public_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                || o[0] == 0
                || (o[0] == 100 && (o[1] & 0xc0) == 64) // 100.64.0.0/10 CGNAT
                || (o[0] == 192 && o[1] == 0 && o[2] == 0) // 192.0.0.0/24
                || (o[0] == 198 && (o[1] & 0xfe) == 18) // 198.18.0.0/15 benchmarking
                || o[0] >= 240
        }
        std::net::IpAddr::V6(v6) => {
            if let Some(v4) = embedded_ipv4(v6) {
                return is_non_public_ip(std::net::IpAddr::V4(v4));
            }
            let s = v6.segments();
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00 // fc00::/7 ULA
                || (s[0] & 0xffc0) == 0xfe80 // fe80::/10 link-local
                || (s[0] & 0xffc0) == 0xfec0 // fec0::/10 site-local (deprecated)
                || (s[0] == 0x2001 && s[1] == 0x0db8) // documentation
        }
    }
}

/// Block link-local and cloud-metadata hosts unconditionally (AWS/GCP/Azure/Alibaba/Oracle IMDS).
fn is_metadata_or_link_local(host: &str) -> bool {
    let h = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    if matches!(
        h.as_str(),
        "metadata" | "metadata.goog" | "metadata.google.internal" | "instance-data"
    ) {
        return true;
    }
    if let Ok(ip) = h.parse::<std::net::IpAddr>() {
        return is_blocked_ip(ip);
    }
    false
}

/// A host the webview named, checked as written: an IP literal against
/// `policy`, a name for the names that mean this machine or a metadata
/// service. Names are vetted again where they resolve (`VettedResolver`) when
/// PageWise resolves them; through a proxy, this is all that can be checked.
fn host_literal_allowed(host: &str, policy: IpPolicy) -> bool {
    if is_metadata_or_link_local(host) {
        return false;
    }
    let h = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    if let Ok(ip) = h.parse::<std::net::IpAddr>() {
        return policy.allows(ip);
    }
    policy == IpPolicy::NoMetadata
        || !(h == "localhost" || h.ends_with(".localhost") || h.ends_with(".local"))
}

/// Whether `model_request` may contact `url` at all (blocks arbitrary SSRF and
/// exfiltration outside configured provider endpoints, 40.0/41.0).
fn target_allowed_for(
    url: &Uri,
    provider: &str,
    bound_base: Option<&str>,
    configured_base: Option<&str>,
) -> bool {
    let host = url.host().unwrap_or("");
    if is_metadata_or_link_local(host) {
        return false;
    }
    if provider == "ollama" {
        if crate::system_proxy::is_loopback(host) {
            return true;
        }
        return configured_base.is_some_and(|b| same_origin(url, b));
    }
    if preset_base_url(provider).is_some_and(|b| same_origin(url, b)) {
        return true;
    }
    if bound_base.is_some_and(|b| same_origin(url, b)) {
        return true;
    }
    configured_base.is_some_and(|b| same_origin(url, b))
}

/// Ollama's default local endpoint: the one non-public origin a typed-key
/// probe may reach (a local OpenAI-compatible server on the default port).
fn is_local_ollama_default(url: &Uri) -> bool {
    let host = url
        .host()
        .unwrap_or("")
        .trim_start_matches('[')
        .trim_end_matches(']');
    matches!(host, "localhost" | "127.0.0.1" | "::1") && url.port_u16() == Some(11434)
}

/// A narrow unsaved connection-test probe (41.0, tightened in 43).
///
/// This is the one path where the webview names a host the reader has not
/// saved and a typed key goes with it, so it must not become a way for a
/// script in the webview to reach the reader's own machine or LAN (router
/// admin pages, local services) with a request body of its choosing:
///
///   - tiny payload (`<= 16 KiB`) and a standard LLM API path: `GET …/models`,
///     or `POST …/chat/completions` / `…/responses` (the Settings connection
///     test sends a one-line prompt);
///   - public addresses only — checked on the literal host here and on every
///     address the name resolves to when it connects (`IpPolicy::PublicOnly`),
///     except Ollama's default `localhost:11434`. A LAN or loopback endpoint
///     works once it is saved in Settings: it is then the configured origin
///     and never reaches this function.
fn is_connection_probe(url: &Uri, request: &ModelRequest) -> bool {
    let host = url.host().unwrap_or("");
    if is_metadata_or_link_local(host) {
        return false;
    }
    if request.body.as_ref().map_or(0, String::len) > MAX_PROBE_REQUEST_BYTES {
        return false;
    }
    if !is_local_ollama_default(url) && !host_literal_allowed(host, IpPolicy::PublicOnly) {
        return false;
    }
    let path = url.path().trim_end_matches('/').to_ascii_lowercase();
    match request.method.as_str() {
        "GET" => path.ends_with("/models"),
        "POST" => path.ends_with("/chat/completions") || path.ends_with("/responses"),
        _ => false,
    }
}

/// The address policy for a request: public-only for a probe (bar Ollama's
/// default local port), else everything but metadata and link-local.
fn probe_policy(url: &Uri) -> IpPolicy {
    if is_local_ollama_default(url) {
        IpPolicy::NoMetadata
    } else {
        IpPolicy::PublicOnly
    }
}

/// The `llm` object of `settings.json` (`src/lib/settings.ts`, v3 or older).
fn llm_settings(app: &AppHandle) -> Option<serde_json::Value> {
    let dir = app.path().app_data_dir().ok()?;
    let text = std::fs::read_to_string(dir.join("settings.json")).ok()?;
    let mut root: serde_json::Value = serde_json::from_str(&text).ok()?;
    Some(root.get_mut("llm")?.take())
}

/// The base URL the reader set for `provider`, if any.
fn configured_base_url(llm: Option<&serde_json::Value>, provider: &str) -> Option<String> {
    let llm = llm?;
    let profile = llm.get("profiles").and_then(|p| p.get(provider));
    let base = match profile {
        Some(p) => p.get("baseURL"),
        // v1: one flat object for the active provider.
        None if llm.get("provider").and_then(|p| p.as_str()) == Some(provider) => {
            llm.get("baseURL")
        }
        None => None,
    };
    base.and_then(|b| b.as_str()).map(str::to_string)
}

/// Where the key lives, read in the order `settings.ts` `loadApiKey` reads it:
/// a plaintext mirror on disk, then "removed" (a `null` mirror or
/// `keyStored: false`), then the OS store.
enum KeySource {
    Mirror(String),
    Removed,
    Store,
}

fn key_source(llm: Option<&serde_json::Value>, provider: &str) -> KeySource {
    let Some(llm) = llm else {
        return KeySource::Store;
    };
    let mirror = llm
        .get("keys")
        .and_then(|k| k.get(provider))
        .or_else(|| llm.get("apiKeys").and_then(|k| k.get(provider)));
    match mirror {
        Some(serde_json::Value::String(s)) if !s.trim().is_empty() => {
            return KeySource::Mirror(s.trim().to_string())
        }
        Some(serde_json::Value::Null) => return KeySource::Removed,
        _ => {}
    }
    if llm
        .get("keyStored")
        .and_then(|k| k.get(provider))
        .and_then(|v| v.as_bool())
        == Some(false)
    {
        return KeySource::Removed;
    }
    KeySource::Store
}

fn usable_key(key: &str) -> Option<String> {
    let key = key.trim();
    let usable = !key.is_empty()
        && key != secrets::STORED_KEY_PLACEHOLDER
        && key.len() <= 2048
        && key.bytes().all(|b| (0x21..0x7f).contains(&b));
    usable.then(|| key.to_string())
}

/// A key typed with this request (never for Ollama), sent only to an allowed
/// endpoint or a tiny unsaved connection-test probe.
fn typed_key(request: &ModelRequest) -> Option<String> {
    if request.provider == "ollama" {
        return None;
    }
    request.api_key.as_deref().and_then(usable_key)
}

struct ResolvedTarget {
    key: Option<String>,
    response_limit: u64,
    /// Which addresses the connection may go to.
    policy: IpPolicy,
}

/// Validate the target origin and resolve the key to send with this request, or None.
fn resolve_key(
    app: &AppHandle,
    request: &ModelRequest,
    url: &Uri,
) -> Result<ResolvedTarget, String> {
    if is_metadata_or_link_local(url.host().unwrap_or("")) {
        return Err("URL does not match the configured provider endpoint".to_string());
    }
    let llm = llm_settings(app);
    let configured = configured_base_url(llm.as_ref(), &request.provider);
    if request.provider == "ollama" {
        if !target_allowed_for(url, "ollama", None, configured.as_deref()) {
            return Err("URL does not match the configured provider endpoint".to_string());
        }
        return Ok(ResolvedTarget {
            key: None,
            response_limit: MAX_RESPONSE_BYTES,
            policy: IpPolicy::NoMetadata,
        });
    }
    // A typed key (connection test before saving, or plaintext mirror fallback)
    // still obeys target policy: full access for configured/preset origins, or a
    // tightly bounded LLM probe for a brand-new candidate endpoint (41.0).
    if let Some(typed) = typed_key(request) {
        if target_allowed_for(url, &request.provider, None, configured.as_deref()) {
            return Ok(ResolvedTarget {
                key: Some(typed),
                response_limit: MAX_RESPONSE_BYTES,
                policy: IpPolicy::NoMetadata,
            });
        }
        if is_connection_probe(url, request) {
            return Ok(ResolvedTarget {
                key: Some(typed),
                response_limit: MAX_PROBE_RESPONSE_BYTES,
                policy: probe_policy(url),
            });
        }
        return Err("URL does not match the configured provider endpoint".to_string());
    }
    let (stored_key, mut bound_origin) = match key_source(llm.as_ref(), &request.provider) {
        KeySource::Mirror(key) => {
            if !target_allowed_for(url, &request.provider, None, configured.as_deref()) {
                return Err("URL does not match the configured provider endpoint".to_string());
            }
            return Ok(ResolvedTarget {
                key: if key_allowed_for(url, &request.provider, configured.as_deref()) {
                    usable_key(&key)
                } else {
                    None
                },
                response_limit: MAX_RESPONSE_BYTES,
                policy: IpPolicy::NoMetadata,
            });
        }
        KeySource::Removed => {
            if !target_allowed_for(url, &request.provider, None, configured.as_deref()) {
                return Err("URL does not match the configured provider endpoint".to_string());
            }
            return Ok(ResolvedTarget {
                key: None,
                response_limit: MAX_RESPONSE_BYTES,
                policy: IpPolicy::NoMetadata,
            });
        }
        KeySource::Store => secrets::stored_key_and_origin(app, &request.provider)?,
    };
    // One-time migration for pre-40.0 `custom` keys that predate vault-bound
    // origins. Preset providers (`openai`, `deepseek`, `openrouter`) keep
    // strict official-origin restriction unless explicitly re-entered for a
    // custom proxy, preventing `settings.json` tampering from redirecting keys.
    if request.provider == "custom" && bound_origin.is_none() && !stored_key.is_empty() {
        if let Some(ref cfg) = configured {
            if !cfg.trim().is_empty() {
                secrets::bind_origin_if_unset(app, &request.provider, cfg);
                bound_origin = Some(cfg.clone());
            }
        }
    }
    if !target_allowed_for(
        url,
        &request.provider,
        bound_origin.as_deref(),
        configured.as_deref(),
    ) {
        return Err("URL does not match the configured provider endpoint".to_string());
    }
    if !key_allowed_for(url, &request.provider, bound_origin.as_deref()) {
        if !stored_key.is_empty() {
            return Err(
                "API key is bound to a different endpoint — re-enter your API key in Settings to authorize this endpoint"
                    .to_string(),
            );
        }
        return Ok(ResolvedTarget {
            key: None,
            response_limit: MAX_RESPONSE_BYTES,
            policy: IpPolicy::NoMetadata,
        });
    }
    Ok(ResolvedTarget {
        key: usable_key(&stored_key),
        response_limit: MAX_RESPONSE_BYTES,
        policy: IpPolicy::NoMetadata,
    })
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

/// Send the request and stream the answer through `emit`, stopping between
/// reads once `cancelled` is set.
fn run(
    request: &ModelRequest,
    url: &Uri,
    key: Option<&str>,
    response_limit: u64,
    policy: IpPolicy,
    cancelled: &AtomicBool,
    mut emit: impl FnMut(Event) -> Result<(), String>,
) -> Result<(), String> {
    if cancelled.load(Ordering::SeqCst) {
        return Ok(());
    }
    // The host as written; the addresses it resolves to are vetted where
    // ureq connects (`VettedResolver`), so there is no second lookup to race.
    if !host_literal_allowed(url.host().unwrap_or(""), policy) {
        return Err("Refusing to contact this address".to_string());
    }
    let builder = build_request(request, url, key)?;
    let agent = agent_for(url, policy);
    let response = match request.method.as_str() {
        "GET" => builder
            .body(())
            .map_err(|e| e.to_string())
            .and_then(|r| agent.run(r).map_err(describe)),
        _ => {
            let body = request.body.clone().unwrap_or_default().into_bytes();
            builder
                .body(body)
                .map_err(|e| e.to_string())
                .and_then(|r| agent.run(r).map_err(describe))
        }
    }?;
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
        .limit(response_limit)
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
    if !KNOWN_PROVIDERS.contains(&request.provider.as_str()) {
        return Err(format!("Unknown provider: {}", request.provider));
    }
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
        let emit = |event: Event| on_event.send(event.into_body()).map_err(|e| e.to_string());
        let outcome = resolve_key(&app, &request, &url).and_then(|target| {
            run(
                &request,
                &url,
                target.key.as_deref(),
                target.response_limit,
                target.policy,
                &flag,
                emit,
            )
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

/// Stop a request the webview gave up on; it ends at its next read.
#[tauri::command]
pub fn model_request_cancel(id: String, requests: State<'_, ModelRequests>) {
    if let Some(flag) = requests.lock().get(&id) {
        flag.store(true, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn uri(s: &str) -> Uri {
        s.parse().unwrap()
    }

    #[test]
    fn the_key_goes_only_to_the_configured_origin() {
        let chat = uri("https://api.openai.com/v1/chat/completions");
        assert!(key_allowed_for(&chat, "openai", None));
        assert!(!key_allowed_for(
            &uri("https://evil.example/v1/chat/completions"),
            "openai",
            None
        ));
        // Same host, another scheme or port: not the configured origin.
        assert!(!key_allowed_for(
            &uri("http://api.openai.com/v1/chat/completions"),
            "openai",
            None
        ));
        assert!(!key_allowed_for(
            &uri("https://api.openai.com:8443/v1"),
            "openai",
            None
        ));
        // Case does not matter; the default port may be spelled out.
        assert!(key_allowed_for(
            &uri("https://API.OpenAI.com:443/v1/responses"),
            "openai",
            None
        ));
        // A base URL the reader set replaces the built-in one.
        let proxy = Some("https://llm-proxy.corp.example/openai/v1");
        assert!(key_allowed_for(
            &uri("https://llm-proxy.corp.example/openai/v1/responses"),
            "openai",
            proxy
        ));
        assert!(!key_allowed_for(&chat, "openai", proxy));
        // A provider's key never goes to another provider's host.
        assert!(!key_allowed_for(
            &uri("https://openrouter.ai/api/v1/chat/completions"),
            "deepseek",
            None
        ));
        assert!(key_allowed_for(
            &uri("https://api.deepseek.com/chat/completions"),
            "deepseek",
            None
        ));
        // Custom: only its own endpoint, and nothing when there is none.
        assert!(key_allowed_for(
            &uri("http://192.168.1.5:8000/v1/chat/completions"),
            "custom",
            Some("http://192.168.1.5:8000/v1")
        ));
        assert!(!key_allowed_for(
            &uri("http://192.168.1.5:8000/v1/chat/completions"),
            "custom",
            None
        ));
        assert!(!key_allowed_for(
            &uri("http://192.168.1.5:8000/v1/chat/completions"),
            "custom",
            Some("  ")
        ));
        // Ollama takes no key, wherever it is.
        assert!(!key_allowed_for(
            &uri("http://localhost:11434/v1/chat/completions"),
            "ollama",
            Some("http://localhost:11434/v1")
        ));
    }

    #[test]
    fn the_key_is_read_where_settings_ts_reads_it() {
        let llm = serde_json::json!({
            "version": 3,
            "profiles": { "custom": { "baseURL": "http://10.0.0.2:9000/v1" } },
            "keys": { "openai": "sk-mirror", "deepseek": null },
            "keyStored": { "openrouter": false, "custom": true },
        });
        assert!(
            matches!(key_source(Some(&llm), "openai"), KeySource::Mirror(k) if k == "sk-mirror")
        );
        assert!(matches!(
            key_source(Some(&llm), "deepseek"),
            KeySource::Removed
        ));
        assert!(matches!(
            key_source(Some(&llm), "openrouter"),
            KeySource::Removed
        ));
        assert!(matches!(key_source(Some(&llm), "custom"), KeySource::Store));
        assert!(matches!(key_source(None, "custom"), KeySource::Store));
        assert_eq!(
            configured_base_url(Some(&llm), "custom").as_deref(),
            Some("http://10.0.0.2:9000/v1")
        );
        assert_eq!(configured_base_url(Some(&llm), "openai"), None);
        // v1: one flat object.
        let v1 = serde_json::json!({ "provider": "custom", "baseURL": "https://x.example/v1", "apiKeys": { "custom": "sk-old" } });
        assert_eq!(
            configured_base_url(Some(&v1), "custom").as_deref(),
            Some("https://x.example/v1")
        );
        assert!(matches!(key_source(Some(&v1), "custom"), KeySource::Mirror(k) if k == "sk-old"));
    }

    #[test]
    fn the_placeholder_and_header_unsafe_values_are_never_sent() {
        assert_eq!(usable_key(secrets::STORED_KEY_PLACEHOLDER), None);
        assert_eq!(usable_key("  "), None);
        assert_eq!(usable_key("sk-1\r\nX-Evil: 1"), None);
        assert_eq!(usable_key(" sk-good "), Some("sk-good".to_string()));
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
            provider: "openai".into(),
            api_key: None,
        }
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
    fn arbitrary_ssrf_targets_and_typed_key_exfil_are_rejected() {
        assert!(!target_allowed_for(
            &uri("http://169.254.169.254/latest/meta-data"),
            "openai",
            None,
            None
        ));
        assert!(!target_allowed_for(
            &uri("http://[fe80::1]/v1/chat/completions"),
            "custom",
            None,
            Some("http://[fe80::1]/v1")
        ));
        assert!(!target_allowed_for(
            &uri("https://attacker.example/exfil"),
            "openai",
            None,
            None
        ));
        assert!(!target_allowed_for(
            &uri("https://attacker.example/exfil"),
            "ollama",
            None,
            None
        ));
        assert!(target_allowed_for(
            &uri("http://127.0.0.1:11434/api/ps"),
            "ollama",
            None,
            None
        ));
        assert!(target_allowed_for(
            &uri("https://api.openai.com/v1/responses"),
            "openai",
            None,
            None
        ));

        // Typed key connection probe: tiny LLM endpoint allowed, metadata/non-LLM/large bodies blocked.
        let mut small_probe = request("https://new-proxy.corp.example/v1/chat/completions", &[]);
        small_probe.provider = "custom".into();
        small_probe.api_key = Some("sk-test".into());
        assert!(is_connection_probe(&uri(&small_probe.url), &small_probe));

        let mut exfil_path = request("https://attacker.example/steal", &[]);
        exfil_path.api_key = Some("x".into());
        assert!(!is_connection_probe(&uri(&exfil_path.url), &exfil_path));

        let mut meta_probe = request("http://169.254.169.254/v1/chat/completions", &[]);
        meta_probe.api_key = Some("x".into());
        assert!(!is_connection_probe(&uri(&meta_probe.url), &meta_probe));

        let mut huge_probe = request("https://attacker.example/v1/chat/completions", &[]);
        huge_probe.api_key = Some("x".into());
        huge_probe.body = Some("a".repeat(MAX_PROBE_REQUEST_BYTES + 1));
        assert!(!is_connection_probe(&uri(&huge_probe.url), &huge_probe));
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
        for private in [
            "127.0.0.1",
            "::1",
            "192.168.1.5",
            "10.1.2.3",
            "172.16.0.1",
            "100.64.1.1",
            "fd12::1",
            "::ffff:10.0.0.1",
            "64:ff9b::7f00:1",
            "2002:c0a8:0101::",
        ] {
            assert!(is_non_public_ip(ip(private)), "{private}");
        }
        for public in ["8.8.8.8", "1.1.1.1", "2606:4700::1111", "::ffff:8.8.8.8"] {
            assert!(!is_non_public_ip(ip(public)), "{public}");
            assert!(IpPolicy::PublicOnly.allows(ip(public)));
        }
        assert!(IpPolicy::NoMetadata.allows(ip("192.168.1.5")));
        assert!(!IpPolicy::PublicOnly.allows(ip("192.168.1.5")));
    }

    #[test]
    fn the_resolver_connects_only_to_vetted_addresses_and_fails_closed() {
        use ureq::unversioned::resolver::Resolver;
        let config = ureq::config::Config::default();
        let timeout = ureq::unversioned::transport::NextTimeout::default();
        let local = VettedResolver {
            policy: IpPolicy::NoMetadata,
        };
        let public = VettedResolver {
            policy: IpPolicy::PublicOnly,
        };
        // Ollama on loopback keeps working for a configured endpoint…
        let addrs = local
            .resolve(&uri("http://127.0.0.1:11434/api"), &config, timeout)
            .unwrap();
        assert!(addrs.iter().all(|a| a.ip().is_loopback()));
        // …a probe may not reach it, nor a metadata address, by any name.
        assert!(public
            .resolve(&uri("http://127.0.0.1:8080/v1/models"), &config, timeout)
            .is_err());
        assert!(local
            .resolve(&uri("http://169.254.169.254/latest"), &config, timeout)
            .is_err());
        assert!(local
            .resolve(
                &uri("http://[::ffff:169.254.169.254]/latest"),
                &config,
                timeout
            )
            .is_err());
        // A name that does not resolve is an error, not a pass.
        assert!(local
            .resolve(&uri("http://no-such-host.invalid/v1"), &config, timeout)
            .is_err());
    }

    #[test]
    fn a_probe_with_a_typed_key_cannot_reach_the_lan() {
        let probe = |url: &str, method: &str| {
            let mut r = request(url, &[]);
            r.provider = "custom".into();
            r.method = method.into();
            r.api_key = Some("sk".into());
            is_connection_probe(&uri(url), &r)
        };
        assert!(probe("https://llm.example.com/v1/chat/completions", "POST"));
        assert!(probe("https://llm.example.com/v1/models", "GET"));
        assert!(!probe("https://llm.example.com/v1/models", "POST"));
        assert!(!probe("https://llm.example.com/v1/chat/completions", "GET"));
        for lan in [
            "http://192.168.1.1/v1/chat/completions",
            "http://10.0.0.2:8000/v1/models",
            "http://127.0.0.1:8080/v1/models",
            "http://localhost:3000/v1/models",
            "http://router.local/v1/models",
            "http://[::1]:8000/v1/models",
            "http://[::ffff:192.168.0.1]/v1/models",
        ] {
            assert!(!probe(lan, "GET"), "{lan}");
        }
        // Ollama's default local port is the one exception, and it gets the
        // loopback-allowing policy; anything else probed is public-only.
        assert!(probe("http://localhost:11434/v1/models", "GET"));
        assert_eq!(
            probe_policy(&uri("http://127.0.0.1:11434/v1/models")),
            IpPolicy::NoMetadata
        );
        assert_eq!(
            probe_policy(&uri("https://llm.example.com/v1/models")),
            IpPolicy::PublicOnly
        );
        // At send time the literal host is checked against the policy too.
        assert!(!host_literal_allowed("192.168.1.1", IpPolicy::PublicOnly));
        assert!(host_literal_allowed("192.168.1.1", IpPolicy::NoMetadata));
        assert!(!host_literal_allowed(
            "169.254.169.254",
            IpPolicy::NoMetadata
        ));
        assert!(!host_literal_allowed(
            "metadata.google.internal",
            IpPolicy::NoMetadata
        ));
    }

    #[test]
    fn a_typed_key_goes_to_a_new_custom_endpoint_but_never_to_ollama() {
        // First-time setup tests a custom endpoint before it is saved (Codex, PR #222).
        let mut r = request("https://llm.example.com/v1/chat/completions", &[]);
        r.provider = "custom".into();
        r.api_key = Some("sk-typed".into());
        assert_eq!(typed_key(&r).as_deref(), Some("sk-typed"));
        r.api_key = Some(secrets::STORED_KEY_PLACEHOLDER.into());
        assert_eq!(typed_key(&r), None);
        r.api_key = Some("sk-typed".into());
        r.provider = "ollama".into();
        assert_eq!(typed_key(&r), None);
    }

    #[test]
    fn only_http_get_and_post_to_known_providers() {
        assert!(check_request(&request("https://api.openai.com/v1", &[])).is_ok());
        assert!(check_request(&request("file:///etc/passwd", &[])).is_err());
        assert!(check_request(&request("ftp://x.example/", &[])).is_err());
        let mut r = request("https://api.openai.com/v1", &[]);
        r.method = "DELETE".into();
        assert!(check_request(&r).is_err());
        let mut r = request("https://api.openai.com/v1", &[]);
        r.provider = "bogus".into();
        assert!(check_request(&r).is_err());
    }

    /// One local HTTP exchange: an error status still arrives as a head and a
    /// body, redirects are NOT followed, and a cancel stops the stream between reads.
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
        let flag = AtomicBool::new(false);
        run(
            &r,
            &url,
            None,
            MAX_RESPONSE_BYTES,
            IpPolicy::NoMetadata,
            &flag,
            |e| {
                events.push(e);
                Ok(())
            },
        )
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
        run(
            &r,
            &url,
            None,
            MAX_RESPONSE_BYTES,
            IpPolicy::NoMetadata,
            &flag,
            |e| {
                redir_events.push(e);
                Ok(())
            },
        )
        .unwrap();
        assert!(matches!(&redir_events[0], Event::Head { status: 307, .. }));

        // Cancelled once the head arrived: no body, no end.
        let mut events = Vec::new();
        run(
            &r,
            &url,
            None,
            MAX_RESPONSE_BYTES,
            IpPolicy::NoMetadata,
            &flag,
            |e| {
                if matches!(e, Event::Head { .. }) {
                    flag.store(true, Ordering::SeqCst);
                }
                events.push(e);
                Ok(())
            },
        )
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
            MAX_RESPONSE_BYTES,
            IpPolicy::NoMetadata,
            &AtomicBool::new(false),
            |_| Ok(()),
        )
        .unwrap_err();
        assert!(err.contains("refused") || err.contains("network"), "{err}");
    }
}
