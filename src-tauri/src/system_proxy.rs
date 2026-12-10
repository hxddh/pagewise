//! The proxy the model requests go through (39.0).
//!
//! The webview's fetch used the operating system's proxy setting; once model
//! requests moved to Rust, a reader whose network reaches the provider only
//! through a proxy set at the OS level (Clash or a corporate proxy with
//! "system proxy" on) would have lost model access. So:
//!
//!   1. `HTTPS_PROXY` / `ALL_PROXY` (either case) set: ureq's own reading of
//!      the environment, with `NO_PROXY`, is used as before.
//!   2. Otherwise the OS setting, re-read at most every 5 s (`model_proxy.rs`
//!      `PROXY_REFRESH_EVERY`; the agent is rebuilt when it changes):
//!      macOS from `scutil --proxy` (HTTPS proxy, else HTTP proxy;
//!      `ExceptionsList` as the bypass list), Windows from the registry key
//!      Internet Options writes (`ProxyEnable` / `ProxyServer` /
//!      `ProxyOverride`, read with `reg query`).
//!   3. Otherwise `HTTP_PROXY` from the environment, as ureq reads it.
//!
//! Not honoured: PAC files and WPAD ("automatic proxy configuration"), which
//! need a JavaScript evaluator; and `<local>` in Windows' bypass list (it has no
//! NO_PROXY equivalent). A proxy switched on or off while the app runs takes
//! effect within about 5 seconds. Bypass entries are matched as
//! NO_PROXY is: an exact host, or `*.suffix` / `.suffix` for subdomains.
//! Loopback is always bypassed, so a local Ollama is never sent to the proxy:
//! `model_proxy.rs` sends requests for this machine through an agent with no
//! proxy at all, whichever of the three set it.

use ureq::{Proxy, ProxyProtocol};

/// A proxy read from the operating system's settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SystemProxy {
    pub host: String,
    pub port: u16,
    /// NO_PROXY-style entries: `host`, `*.suffix`, `.suffix`.
    pub bypass: Vec<String>,
}

/// Hosts never sent to a system proxy, whatever its bypass list says.
const LOOPBACK: &[&str] = &["localhost", "127.0.0.1", "::1", "[::1]"];

/// A host that is this machine: requests to it never go through a proxy.
pub(crate) fn is_loopback(host: &str) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    host.eq_ignore_ascii_case("localhost")
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

/// Resolved proxy settings: the ureq Proxy plus raw bypass rules (for CIDR and
/// prefix-wildcard rules like `192.168.0.0/16` or `10.*` that ureq's `no_proxy`
/// does not parse).
pub(crate) struct ResolvedProxy {
    pub key: String,
    pub proxy: Option<Proxy>,
    pub bypass: Vec<String>,
}

/// Whether `host` matches a bypass entry: exact host, suffix (`.example` / `*.example`),
/// IPv4 prefix wildcard (`127.*`, `192.168.*`), or IPv4/IPv6 CIDR (`192.168.0.0/16`).
pub(crate) fn host_matches_bypass(host: &str, entry: &str) -> bool {
    let host = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    let entry = entry
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    if host.is_empty() || entry.is_empty() {
        return false;
    }
    if entry == "*" || host == entry {
        return true;
    }
    if entry == "<local>" {
        return !host.contains('.') && !host.contains(':');
    }
    if let Some((net_str, prefix_str)) = entry.split_once('/') {
        if let (Ok(ip), Ok(net), Ok(bits)) = (
            host.parse::<std::net::IpAddr>(),
            net_str.parse::<std::net::IpAddr>(),
            prefix_str.parse::<u32>(),
        ) {
            return match (ip, net) {
                (std::net::IpAddr::V4(a), std::net::IpAddr::V4(b)) if bits <= 32 => {
                    let mask = if bits == 0 {
                        0u32
                    } else {
                        !0u32 << (32 - bits)
                    };
                    (u32::from(a) & mask) == (u32::from(b) & mask)
                }
                (std::net::IpAddr::V6(a), std::net::IpAddr::V6(b)) if bits <= 128 => {
                    let mask = if bits == 0 {
                        0u128
                    } else {
                        !0u128 << (128 - bits)
                    };
                    (u128::from(a) & mask) == (u128::from(b) & mask)
                }
                _ => false,
            };
        }
    }
    if let Some(prefix) = entry.strip_suffix('*') {
        if !prefix.is_empty() && !prefix.starts_with('.') {
            return host.starts_with(prefix);
        }
    }
    if let Some(suffix) = entry.strip_prefix("*.").or_else(|| entry.strip_prefix('.')) {
        return host == suffix || host.ends_with(&format!(".{suffix}"));
    }
    false
}

pub(crate) fn is_bypassed(host: &str, bypass: &[String]) -> bool {
    is_loopback(host) || bypass.iter().any(|entry| host_matches_bypass(host, entry))
}

/// The proxy for the model agent, by the order in the module comment (40.0:
/// falls through to OS proxy if env proxy cannot be parsed, e.g. `socks5://`).
pub(crate) fn resolve_proxy() -> ResolvedProxy {
    let env_var = |name: &str| {
        std::env::var(name)
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    };
    let env_no_proxy = env_var("NO_PROXY")
        .or_else(|| env_var("no_proxy"))
        .unwrap_or_default();
    let env_bypass: Vec<String> = env_no_proxy
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    if ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .any(|n| env_var(n).is_some())
    {
        if let Some(proxy) = Proxy::try_from_env() {
            let key = format!("env:{}:{}:{}", proxy.host(), proxy.port(), env_no_proxy);
            return ResolvedProxy {
                key,
                proxy: Some(proxy),
                bypass: env_bypass,
            };
        }
    }
    if let Some(system) = read_system_proxy() {
        let mut bypass = system.bypass.clone();
        bypass.extend(env_bypass.iter().cloned());
        if let Some(proxy) = to_ureq(&system, &env_no_proxy) {
            let key = format!("sys:{}:{}:{}", system.host, system.port, bypass.join(","));
            return ResolvedProxy {
                key,
                proxy: Some(proxy),
                bypass,
            };
        }
        eprintln!(
            "[model-proxy] the system proxy {}:{} could not be used",
            system.host, system.port
        );
    }
    if let Some(proxy) = Proxy::try_from_env() {
        let key = format!(
            "http-env:{}:{}:{}",
            proxy.host(),
            proxy.port(),
            env_no_proxy
        );
        return ResolvedProxy {
            key,
            proxy: Some(proxy),
            bypass: env_bypass,
        };
    }
    ResolvedProxy {
        key: "direct".to_string(),
        proxy: None,
        bypass: env_bypass,
    }
}

fn to_ureq(system: &SystemProxy, env_no_proxy: &str) -> Option<Proxy> {
    let mut builder = Proxy::builder(ProxyProtocol::Http)
        .host(&system.host)
        .port(system.port);
    let extra = env_no_proxy
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty());
    for entry in LOOPBACK
        .iter()
        .copied()
        .chain(
            system
                .bypass
                .iter()
                .map(String::as_str)
                .filter(|s| *s != "<local>"),
        )
        .chain(extra)
    {
        builder = builder.no_proxy(entry);
    }
    builder.build().ok()
}

#[cfg(target_os = "macos")]
fn read_system_proxy() -> Option<SystemProxy> {
    let out = std::process::Command::new("/usr/sbin/scutil")
        .arg("--proxy")
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    parse_scutil(&String::from_utf8_lossy(&out.stdout))
}

#[cfg(windows)]
fn read_system_proxy() -> Option<SystemProxy> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = std::process::Command::new("reg")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    parse_reg_query(&String::from_utf8_lossy(&out.stdout))
}

#[cfg(not(any(target_os = "macos", windows)))]
fn read_system_proxy() -> Option<SystemProxy> {
    // Linux desktops keep it in GNOME/KDE settings; the environment variables
    // are the convention there, and step 1/3 read them.
    None
}

/// `scutil --proxy` output: a `<dictionary>` of `Key : value` lines, with
/// `ExceptionsList : <array> { 0 : host … }`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn parse_scutil(text: &str) -> Option<SystemProxy> {
    let mut values = std::collections::HashMap::new();
    let mut bypass = Vec::new();
    let mut in_exceptions = false;
    for line in text.lines().map(str::trim) {
        if in_exceptions {
            if line.starts_with('}') {
                in_exceptions = false;
            } else if let Some((_, host)) = line.split_once(" : ") {
                bypass.push(host.trim().to_string());
            }
            continue;
        }
        let Some((key, value)) = line.split_once(" : ") else {
            continue;
        };
        let (key, value) = (key.trim(), value.trim());
        if key == "ExceptionsList" && value.starts_with("<array>") {
            in_exceptions = !value.ends_with('}');
        } else {
            values.insert(key.to_string(), value.to_string());
        }
    }
    let pick = |scheme: &str| -> Option<(String, u16)> {
        if values.get(&format!("{scheme}Enable")).map(String::as_str) != Some("1") {
            return None;
        }
        let host = values
            .get(&format!("{scheme}Proxy"))
            .filter(|h| !h.is_empty())?
            .clone();
        let port = values
            .get(&format!("{scheme}Port"))
            .and_then(|p| p.parse().ok())
            .unwrap_or(80);
        Some((host, port))
    };
    let (host, port) = pick("HTTPS").or_else(|| pick("HTTP"))?;
    Some(SystemProxy { host, port, bypass })
}

/// `reg query` output for the Internet Settings key: `Name    REG_TYPE    data`.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn parse_reg_query(text: &str) -> Option<SystemProxy> {
    let value = |name: &str| -> Option<String> {
        text.lines().find_map(|line| {
            let line = line.trim();
            let rest = line.strip_prefix(name)?;
            // The name must end here (ProxyServer, not ProxyServerFoo).
            let rest = rest.strip_prefix(|c: char| c.is_whitespace())?.trim_start();
            let after_type = rest.strip_prefix("REG_")?;
            let data = after_type
                .split_once(char::is_whitespace)
                .map_or("", |(_, d)| d);
            Some(data.trim().to_string())
        })
    };
    let enabled = value("ProxyEnable").is_some_and(|v| {
        let v = v.trim_start_matches("0x");
        u32::from_str_radix(v, 16).is_ok_and(|n| n != 0)
    });
    if !enabled {
        return None;
    }
    let (host, port) = parse_proxy_server(&value("ProxyServer")?)?;
    let bypass = value("ProxyOverride")
        .unwrap_or_default()
        .split(';')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    Some(SystemProxy { host, port, bypass })
}

/// `ProxyServer`: `host:port`, `[ipv6]:port`, or per scheme `http=h:p;https=h:p;socks=h:p`.
/// The HTTPS entry wins, then HTTP; a SOCKS-only setting is not used.
fn parse_proxy_server(value: &str) -> Option<(String, u16)> {
    let value = value.trim();
    let chosen = if value.contains('=') {
        let entry = |scheme: &str| {
            value.split(';').find_map(|part| {
                let (k, v) = part.split_once('=')?;
                (k.trim().eq_ignore_ascii_case(scheme)).then(|| v.trim())
            })
        };
        entry("https").or_else(|| entry("http"))?
    } else {
        value.split(';').next()?.trim()
    };
    let chosen = chosen
        .split_once("://")
        .map_or(chosen, |(_, rest)| rest)
        .trim_end_matches('/');
    if chosen.is_empty() {
        return None;
    }
    if let Some(rest) = chosen.strip_prefix('[') {
        let (host, after) = rest.split_once(']')?;
        if host.is_empty() {
            return None;
        }
        let port = if let Some(p) = after.strip_prefix(':') {
            p.parse().ok()?
        } else if after.is_empty() {
            80
        } else {
            return None;
        };
        return Some((host.to_string(), port));
    }
    match chosen.rsplit_once(':') {
        Some((host, port)) if !host.is_empty() && !host.contains(':') => {
            Some((host.to_string(), port.parse().ok()?))
        }
        _ => Some((chosen.to_string(), 80)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCUTIL_CLASH: &str = "<dictionary> {
  ExceptionsList : <array> {
    0 : 127.0.0.1
    1 : 192.168.0.0/16
    2 : localhost
    3 : *.local
    4 : corp.example
  }
  FTPPassive : 1
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7891
  HTTPSProxy : 127.0.0.2
  SOCKSEnable : 1
  SOCKSPort : 7890
  SOCKSProxy : 127.0.0.1
}
";

    #[test]
    fn scutil_https_first_then_http_and_the_exceptions() {
        let p = parse_scutil(SCUTIL_CLASH).unwrap();
        assert_eq!((p.host.as_str(), p.port), ("127.0.0.2", 7891));
        assert_eq!(
            p.bypass,
            [
                "127.0.0.1",
                "192.168.0.0/16",
                "localhost",
                "*.local",
                "corp.example"
            ]
        );

        let http_only = SCUTIL_CLASH.replace("HTTPSEnable : 1", "HTTPSEnable : 0");
        let p = parse_scutil(&http_only).unwrap();
        assert_eq!((p.host.as_str(), p.port), ("127.0.0.1", 7890));

        // Nothing enabled (a PAC-only setup looks like this too): no proxy.
        let off = "<dictionary> {\n  FTPPassive : 1\n  HTTPEnable : 0\n  ProxyAutoConfigEnable : 1\n  ProxyAutoConfigURLString : http://wpad/proxy.pac\n}\n";
        assert_eq!(parse_scutil(off), None);
        assert_eq!(parse_scutil(""), None);
    }

    const REG_PLAIN: &str = "\r
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\r
    DisableCachingOfSSLPages    REG_DWORD    0x0\r
    ProxyEnable    REG_DWORD    0x1\r
    ProxyServer    REG_SZ    127.0.0.1:7890\r
    ProxyOverride    REG_SZ    localhost;127.*;10.*;*.corp.example;<local>\r
    AutoConfigURL    REG_SZ    http://wpad/proxy.pac\r
\r
";

    #[test]
    fn reg_query_plain_server_and_override() {
        let p = parse_reg_query(REG_PLAIN).unwrap();
        assert_eq!((p.host.as_str(), p.port), ("127.0.0.1", 7890));
        assert_eq!(
            p.bypass,
            ["localhost", "127.*", "10.*", "*.corp.example", "<local>"]
        );
        assert!(is_bypassed("intranet", &p.bypass));
        assert!(!is_bypassed("api.openai.com", &p.bypass));
        assert_eq!(
            parse_proxy_server("[::1]:7890"),
            Some(("::1".to_string(), 7890))
        );

        let off = REG_PLAIN.replace("0x1", "0x0");
        assert_eq!(parse_reg_query(&off), None);
        assert_eq!(parse_reg_query(""), None);
    }

    #[test]
    fn loopback_hosts_are_recognised_whatever_proxy_is_set() {
        // Codex, PR #222: HTTPS_PROXY without NO_PROXY sent localhost:11434 to the proxy.
        for host in [
            "localhost",
            "LOCALHOST",
            "127.0.0.1",
            "127.0.0.2",
            "::1",
            "[::1]",
        ] {
            assert!(is_loopback(host), "{host}");
        }
        for host in ["api.openai.com", "10.0.0.5", "localhost.example.com", ""] {
            assert!(!is_loopback(host), "{host}");
        }
    }

    #[test]
    fn reg_query_per_scheme_server() {
        let text = REG_PLAIN.replace(
            "127.0.0.1:7890",
            "http=proxy.corp:8080;https=secure.corp:8443;socks=s.corp:1080",
        );
        let p = parse_reg_query(&text).unwrap();
        assert_eq!((p.host.as_str(), p.port), ("secure.corp", 8443));

        assert_eq!(
            parse_proxy_server("http=proxy.corp:8080;ftp=f:21"),
            Some(("proxy.corp".into(), 8080))
        );
        assert_eq!(parse_proxy_server("socks=s.corp:1080"), None);
        assert_eq!(
            parse_proxy_server("http://proxy.corp:3128/"),
            Some(("proxy.corp".into(), 3128))
        );
        assert_eq!(
            parse_proxy_server("proxy.corp"),
            Some(("proxy.corp".into(), 80))
        );
    }

    #[test]
    fn the_bypass_list_works_as_no_proxy_and_loopback_is_never_proxied() {
        let system = SystemProxy {
            host: "127.0.0.1".into(),
            port: 7890,
            bypass: vec!["*.corp.example".into(), "intranet".into()],
        };
        let proxy = to_ureq(&system, "llm.internal").unwrap();
        let bypassed = |u: &str| proxy.is_no_proxy(&u.parse().unwrap());
        assert!(!bypassed("https://api.openai.com/v1"));
        assert!(bypassed("https://wiki.corp.example/"));
        assert!(bypassed("http://intranet/"));
        assert!(bypassed("http://llm.internal/v1"));
        assert!(bypassed("http://localhost:11434/v1"));
        assert!(bypassed("http://127.0.0.1:11434/v1"));
        assert_eq!((proxy.host(), proxy.port()), ("127.0.0.1", 7890));
    }

    #[test]
    fn cidr_and_prefix_wildcards_bypass_lan_hosts() {
        let bypass = vec![
            "192.168.0.0/16".into(),
            "10.*".into(),
            "*.corp.local".into(),
            "fe80::/10".into(),
        ];
        assert!(is_bypassed("192.168.1.42", &bypass));
        assert!(!is_bypassed("192.169.1.42", &bypass));
        assert!(is_bypassed("10.0.5.9", &bypass));
        assert!(is_bypassed("ollama.corp.local", &bypass));
        assert!(is_bypassed("[fe80::1]", &bypass));
        assert!(!is_bypassed("api.openai.com", &bypass));
    }
}
