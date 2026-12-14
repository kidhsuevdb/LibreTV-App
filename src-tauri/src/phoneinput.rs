//! 电视端「手机扫码输入」：在局域网里开一个极小的 HTTP 页面。
//! 手机扫码后输入片名，电视通过 Tauri 命令轮询取走查询并触发搜索。

use serde::Serialize;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream, UdpSocket};
use std::process::Command;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

const BASE_PORT: u16 = 39201;
const PORT_TRIES: u16 = 10;
const MAX_QUERY_CHARS: usize = 80;
const PAGE: &str = include_str!("phone_search.html");

static PORT: Mutex<Option<u16>> = Mutex::new(None);
static PENDING: Mutex<Option<String>> = Mutex::new(None);

#[derive(Serialize, Clone)]
pub struct PhoneInputInfo {
    pub url: String,
    pub ip: String,
    pub port: u16,
}

pub fn info() -> Result<PhoneInputInfo, String> {
    let port = ensure_server()?;
    let ip = local_ip().ok_or_else(|| "未找到局域网地址".to_string())?;
    Ok(PhoneInputInfo {
        url: format!("http://{}:{}/", ip, port),
        ip,
        port,
    })
}

pub fn take() -> Option<String> {
    PENDING.lock().ok().and_then(|mut p| p.take())
}

fn ensure_server() -> Result<u16, String> {
    let mut guard = PORT.lock().map_err(|_| "端口锁不可用".to_string())?;
    if let Some(port) = *guard {
        return Ok(port);
    }
    let mut listener = None;
    for port in BASE_PORT..BASE_PORT.saturating_add(PORT_TRIES) {
        if let Ok(l) = TcpListener::bind(("0.0.0.0", port)) {
            listener = Some(l);
            break;
        }
    }
    let listener = match listener.or_else(|| TcpListener::bind(("0.0.0.0", 0)).ok()) {
        Some(l) => l,
        None => return Err("手机输入服务端口不可用".to_string()),
    };
    let port = listener
        .local_addr()
        .map(|a| a.port())
        .map_err(|e| e.to_string())?;
    thread::spawn(move || {
        for stream in listener.incoming() {
            match stream {
                Ok(s) => {
                    thread::spawn(move || {
                        let _ = handle(s);
                    });
                }
                Err(_) => break,
            }
        }
    });
    *guard = Some(port);
    Ok(port)
}

fn local_ip() -> Option<String> {
    if let Ok(sock) = UdpSocket::bind(("0.0.0.0", 0)) {
        if sock.connect(("8.8.8.8", 80)).is_ok() {
            if let Ok(addr) = sock.local_addr() {
                let ip = addr.ip();
                if !ip.is_loopback() && !ip.is_unspecified() {
                    return Some(ip.to_string());
                }
            }
        }
    }
    // 没有默认路由时退回系统的 ip 命令（Android 自带）。
    for cmd in ["ip", "/system/bin/ip"] {
        if let Ok(out) = Command::new(cmd).args(["-4", "addr"]).output() {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout);
                for line in text.lines() {
                    let line = line.trim();
                    if let Some(rest) = line.strip_prefix("inet ") {
                        let ip = rest.split('/').next().unwrap_or("").trim();
                        if !ip.is_empty() && !ip.starts_with("127.") {
                            return Some(ip.to_string());
                        }
                    }
                }
            }
        }
    }
    None
}

fn reply(stream: &mut TcpStream, status: &str, content_type: &str, body: &[u8]) {
    let head = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
        status,
        content_type,
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
}

fn handle(mut stream: TcpStream) -> std::io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buf = [0u8; 8192];
    let mut used = 0usize;
    loop {
        if used >= buf.len() - 1 {
            break;
        }
        let n = stream.read(&mut buf[used..])?;
        if n == 0 {
            break;
        }
        used += n;
        if buf[..used].windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let text = String::from_utf8_lossy(&buf[..used]).to_string();
    let first = text.lines().next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");

    if method == "OPTIONS" {
        reply(
            &mut stream,
            "204 No Content",
            "text/plain; charset=utf-8",
            b"",
        );
        return Ok(());
    }
    if method != "GET" {
        reply(
            &mut stream,
            "405 Method Not Allowed",
            "text/plain; charset=utf-8",
            b"method not allowed",
        );
        return Ok(());
    }

    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p, q),
        None => (target, ""),
    };
    match path {
        "/" => {
            reply(
                &mut stream,
                "200 OK",
                "text/html; charset=utf-8",
                PAGE.as_bytes(),
            );
        }
        "/search" => {
            let mut q = String::new();
            for part in query.split('&') {
                if let Some(v) = part.strip_prefix("q=") {
                    let v = v.replace('+', " ");
                    if let Ok(decoded) = urlencoding::decode(&v) {
                        q = decoded.trim().chars().take(MAX_QUERY_CHARS).collect();
                    }
                    break;
                }
            }
            if !q.is_empty() {
                if let Ok(mut pending) = PENDING.lock() {
                    *pending = Some(q);
                }
            }
            reply(
                &mut stream,
                "200 OK",
                "application/json; charset=utf-8",
                b"{\"ok\":true}",
            );
        }
        "/health" => {
            reply(
                &mut stream,
                "200 OK",
                "text/plain; charset=utf-8",
                b"ok",
            );
        }
        _ => {
            reply(
                &mut stream,
                "404 Not Found",
                "text/plain; charset=utf-8",
                b"not found",
            );
        }
    }
    Ok(())
}
