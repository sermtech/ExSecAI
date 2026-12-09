//! Asking the dashboard, over a plain loopback socket (no HTTP client crate:
//! one fixed route). Pattern from Butler's `app/src-tauri/src/daemon.rs`.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(3);

fn addr(port: u16) -> SocketAddr {
    SocketAddr::from(([127, 0, 0, 1], port))
}

/// `(listening, answering)` from ONE connection: a refused connect to a
/// closed local port takes about 2 s on Windows (measured 2026-10-11), so
/// this never connects twice. `ask_http` false sends no request at all, so it
/// leaves no line in the dashboard's request log. BLOCKING: never call it on
/// the app's main thread -- that froze the window ("Not Responding").
pub fn probe(port: u16, ask_http: bool) -> (bool, bool) {
    let Ok(s) = TcpStream::connect_timeout(&addr(port), TIMEOUT) else {
        return (false, false);
    };
    if !ask_http {
        return (true, false);
    }
    (true, status(s, port, "/api/status").is_ok_and(|code| code == 200))
}

fn status(mut s: TcpStream, port: u16, path: &str) -> std::io::Result<u16> {
    s.set_read_timeout(Some(TIMEOUT))?;
    s.set_write_timeout(Some(TIMEOUT))?;
    write!(s, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n")?;
    let mut head = Vec::new();
    let mut buf = [0u8; 256];
    while !head.windows(2).any(|w| w == b"\r\n") {
        let n = s.read(&mut buf)?;
        if n == 0 {
            break;
        }
        head.extend_from_slice(&buf[..n]);
    }
    let line = String::from_utf8_lossy(&head);
    line.split_whitespace()
        .nth(1)
        .and_then(|c| c.parse().ok())
        .ok_or_else(|| std::io::Error::other(format!("not an HTTP answer: {line:?}")))
}
