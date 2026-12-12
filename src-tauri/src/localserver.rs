//! 本机 127.0.0.1 媒体服务：把下载好的 MP4 用带 Range 的 HTTP 喂给 WebView 里的
//! `<video>`。WebView 不能直接读 /sdcard，走一个本机端口最稳，也顺便绕开 file:// 限制。

use crate::download::{self, DownloadState, ServerInfo};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const PORT: u16 = 39127;

pub fn start(app: AppHandle) -> ServerInfo {
    let token = download::start_server_info(&app).token;
    let port_file = app
        .path()
        .app_data_dir()
        .map(|d| d.join("local_port"))
        .unwrap_or_default();
    let saved = std::fs::read_to_string(&port_file)
        .ok()
        .and_then(|s| s.trim().parse::<u16>().ok());
    let mut listener = None;
    if let Some(p) = saved {
        if let Ok(l) = TcpListener::bind(("127.0.0.1", p)) {
            listener = Some(l);
        }
    }
    let listener = listener
        .or_else(|| TcpListener::bind(("127.0.0.1", PORT)).ok())
        .or_else(|| TcpListener::bind(("127.0.0.1", 0)).ok())
        .expect("local media server bind failed");
    let port = listener.local_addr().map(|a| a.port()).unwrap_or(PORT);
    let _ = std::fs::write(&port_file, port.to_string());
    let info = ServerInfo {
        port,
        token: token.clone(),
    };
    thread::spawn(move || {
        for stream in listener.incoming() {
            match stream {
                Ok(s) => {
                    let a = app.clone();
                    let t = token.clone();
                    thread::spawn(move || {
                        let _ = handle(s, &a, &t);
                    });
                }
                Err(_) => break,
            }
        }
    });
    info
}

fn cors() -> String {
    "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range, Content-Type\r\nAccess-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges\r\n".to_string()
}

fn reply(stream: &mut TcpStream, code: &str, extra: &str, body: &[u8]) {
    let head = format!(
        "HTTP/1.1 {code}\r\n{}Connection: close\r\n{extra}Content-Length: {}\r\n\r\n",
        cors(),
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
}

fn handle(mut stream: TcpStream, app: &AppHandle, token: &str) -> std::io::Result<()> {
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
    let mut lines = text.lines();
    let first = lines.next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");

    if method == "OPTIONS" {
        reply(&mut stream, "204 No Content", "", b"");
        return Ok(());
    }
    if target == "/health" {
        reply(&mut stream, "200 OK", "Content-Type: text/plain\r\n", b"ok");
        return Ok(());
    }

    // 单文件 TS 的本地播放列表（手机版）；电视包不会请求它
    let hls_prefix = format!("/hls/{token}/");
    if let Some(rest) = target.strip_prefix(&hls_prefix) {
        let name = rest.split('?').next().unwrap_or("");
        if let Some(id) = name.strip_suffix(".m3u8") {
            if !id.is_empty() {
                let p = download::hls_playlist_path(app, id);
                if let Ok(body) = std::fs::read(&p) {
                    reply(
                        &mut stream,
                        "200 OK",
                        "Content-Type: application/vnd.apple.mpegurl\r\nCache-Control: no-store\r\n",
                        &body,
                    );
                    return Ok(());
                }
            }
        }
        reply(&mut stream, "404 Not Found", "", b"not found");
        return Ok(());
    }

    let prefix = format!("/media/{token}/");
    let id = match target.strip_prefix(&prefix) {
        Some(v) => v.split('?').next().unwrap_or(""),
        None => {
            reply(&mut stream, "403 Forbidden", "", b"forbidden");
            return Ok(());
        }
    };
    if id.is_empty() {
        reply(&mut stream, "404 Not Found", "", b"not found");
        return Ok(());
    }
    let path: PathBuf = match download::find_file(app, id) {
        Some(p) => p,
        None => {
            reply(&mut stream, "404 Not Found", "", b"not found");
            return Ok(());
        }
    };
    let ctype = if path
        .extension()
        .map(|e| e == "ts")
        .unwrap_or(false)
    {
        "video/mp2t"
    } else {
        "video/mp4"
    };
    let mut file = match File::open(&path) {
        Ok(f) => f,
        Err(_) => {
            reply(&mut stream, "404 Not Found", "", b"not found");
            return Ok(());
        }
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let range = lines
        .find(|l| l.to_ascii_lowercase().starts_with("range:"))
        .and_then(|l| l.split_once('=').map(|(_, v)| v.trim().to_string()));

    let (start, end) = match parse_range(range.as_deref(), len) {
        Some(v) => v,
        None => {
            let head = format!(
                "HTTP/1.1 416 Range Not Satisfiable\r\n{}Content-Range: bytes */{len}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
                cors()
            );
            let _ = stream.write_all(head.as_bytes());
            return Ok(());
        }
    };
    let count = end - start + 1;
    if method == "HEAD" {
        let head = format!(
            "HTTP/1.1 200 OK\r\n{}Content-Type: {ctype}\r\nAccept-Ranges: bytes\r\nContent-Length: {len}\r\nConnection: close\r\n\r\n",
            cors()
        );
        let _ = stream.write_all(head.as_bytes());
        return Ok(());
    }
    let status = if range.is_some() {
        "206 Partial Content"
    } else {
        "200 OK"
    };
    let head = format!(
        "HTTP/1.1 {status}\r\n{}Content-Type: {ctype}\r\nAccept-Ranges: bytes\r\nContent-Length: {count}\r\nContent-Range: bytes {start}-{end}/{len}\r\nConnection: close\r\n\r\n",
        cors()
    );
    stream.write_all(head.as_bytes())?;
    if start > 0 {
        file.seek(SeekFrom::Start(start))?;
    }
    let mut remaining = count;
    let mut chunk = vec![0u8; 64 * 1024];
    while remaining > 0 {
        let want = remaining.min(chunk.len() as u64) as usize;
        let n = file.read(&mut chunk[..want])?;
        if n == 0 {
            break;
        }
        stream.write_all(&chunk[..n])?;
        remaining -= n as u64;
    }
    Ok(())
}

fn parse_range(v: Option<&str>, len: u64) -> Option<(u64, u64)> {
    if len == 0 {
        return Some((0, 0));
    }
    let raw = v.unwrap_or("");
    if raw.is_empty() {
        return Some((0, len.saturating_sub(1)));
    }
    let (a, b) = raw.split_once('-')?;
    let start = if a.trim().is_empty() {
        // suffix: bytes=-N
        let n = b.trim().parse::<u64>().ok()?;
        len.saturating_sub(n)
    } else {
        a.trim().parse::<u64>().ok()?
    };
    let end = if b.trim().is_empty() {
        len.saturating_sub(1)
    } else {
        b.trim().parse::<u64>().ok()?.min(len.saturating_sub(1))
    };
    if start > end || start >= len {
        return None;
    }
    Some((start, end))
}
