//! 最小 HLS 解析：主播放列表选最高码率，媒体播放列表取分片 + AES-128 密钥信息。
//! 只服务「下载」这一条链路，不做直播、fMP4、ByteRange。

use std::collections::HashMap;
use url::Url;

#[derive(Debug, Clone)]
pub struct KeyInfo {
    pub uri: String,
    pub iv: Option<[u8; 16]>,
}

#[derive(Debug, Clone)]
pub struct Segment {
    pub url: String,
    pub duration: f64,
    pub key: Option<KeyInfo>,
    pub seq: u64,
}

#[derive(Debug, Clone)]
pub struct MediaPlaylist {
    pub segments: Vec<Segment>,
    pub duration: f64,
}

#[derive(Debug, Clone)]
pub struct Variant {
    pub url: String,
    pub bandwidth: u64,
    /// 分辨率高度（RESOLUTION=1920x1080 里的 1080）；没有就是 0
    pub height: u32,
}

#[derive(Debug, Clone)]
pub enum Playlist {
    Master(Vec<Variant>),
    Media(MediaPlaylist),
}

fn attrs(line: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let mut parts: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut in_quote = false;
    for c in line.chars() {
        match c {
            '"' => {
                in_quote = !in_quote;
                cur.push(c);
            }
            ',' if !in_quote => {
                parts.push(cur.clone());
                cur.clear();
            }
            _ => cur.push(c),
        }
    }
    if !cur.trim().is_empty() {
        parts.push(cur);
    }
    for p in parts {
        if let Some((k, v)) = p.split_once('=') {
            let key = k.trim().to_uppercase();
            let val = v.trim().trim_matches('"').to_string();
            out.insert(key, val);
        }
    }
    out
}

fn parse_iv(s: &str) -> Option<[u8; 16]> {
    let raw = s.trim().trim_start_matches("0x").trim_start_matches("0X");
    if raw.len() != 32 || !raw.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = [0u8; 16];
    for i in 0..16 {
        out[i] = u8::from_str_radix(&raw[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

fn resolve(base: &Url, raw: &str) -> Result<String, String> {
    base.join(raw.trim())
        .map(|u| u.to_string())
        .map_err(|e| format!("播放列表里的地址解析失败：{e}"))
}

/// 解析一个 m3u8 文本；base 用来把相对地址补全。
pub fn parse(text: &str, base: &Url) -> Result<Playlist, String> {
    let body = text.trim_start_matches('\u{feff}').trim();
    if !body.starts_with("#EXTM3U") {
        return Err("这不是 m3u8 播放列表".to_string());
    }
    if body.contains("#EXT-X-STREAM-INF") {
        let mut variants = Vec::new();
        let mut pending: Option<(u64, u32)> = None;
        for line in body.lines() {
            let l = line.trim();
            if l.starts_with("#EXT-X-STREAM-INF:") {
                let a = attrs(&l["#EXT-X-STREAM-INF:".len()..]);
                let bw = a
                    .get("BANDWIDTH")
                    .or_else(|| a.get("AVERAGE-BANDWIDTH"))
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(0);
                let h = a
                    .get("RESOLUTION")
                    .and_then(|v| v.split('x').nth(1))
                    .and_then(|v| v.trim().parse::<u32>().ok())
                    .unwrap_or(0);
                pending = Some((bw, h));
            } else if !l.is_empty() && !l.starts_with('#') {
                if let Some((bw, h)) = pending.take() {
                    variants.push(Variant {
                        url: resolve(base, l)?,
                        bandwidth: bw,
                        height: h,
                    });
                }
            }
        }
        if variants.is_empty() {
            return Err("主播放列表里没有可用的清晰度".to_string());
        }
        variants.sort_by(|a, b| b.bandwidth.cmp(&a.bandwidth));
        return Ok(Playlist::Master(variants));
    }

    let mut segments = Vec::new();
    let mut duration = 0.0f64;
    let mut pending_dur: Option<f64> = None;
    let mut current_key: Option<KeyInfo> = None;
    let mut media_seq: u64 = 0;
    let mut index: u64 = 0;

    for line in body.lines() {
        let l = line.trim();
        if l.is_empty() {
            continue;
        }
        if let Some(rest) = l.strip_prefix("#EXT-X-MEDIA-SEQUENCE:") {
            media_seq = rest.trim().parse::<u64>().unwrap_or(0);
            continue;
        }
        if l.starts_with("#EXT-X-KEY:") {
            let a = attrs(&l["#EXT-X-KEY:".len()..]);
            let method = a.get("METHOD").cloned().unwrap_or_default().to_uppercase();
            if method == "NONE" {
                current_key = None;
            } else if method == "AES-128" {
                let uri = a
                    .get("URI")
                    .ok_or_else(|| "AES-128 密钥没有地址".to_string())?;
                current_key = Some(KeyInfo {
                    uri: resolve(base, uri)?,
                    iv: a.get("IV").and_then(|v| parse_iv(v)),
                });
            } else {
                return Err(format!("这个源用 {method} 加密，暂不支持离线下载"));
            }
            continue;
        }
        if l.starts_with("#EXT-X-MAP:") {
            return Err("这个源是 fMP4 切片，暂不支持下载".to_string());
        }
        if l.starts_with("#EXT-X-BYTERANGE:") {
            return Err("这个源用 ByteRange 切片，暂不支持下载".to_string());
        }
        if let Some(rest) = l.strip_prefix("#EXTINF:") {
            let d = rest.split(',').next().unwrap_or("0").trim();
            pending_dur = d.parse::<f64>().ok().or(Some(0.0));
            continue;
        }
        if l.starts_with('#') {
            continue;
        }
        if let Some(d) = pending_dur.take() {
            let seg = Segment {
                url: resolve(base, l)?,
                duration: d,
                key: current_key.clone(),
                seq: media_seq.saturating_add(index),
            };
            duration += d.max(0.0);
            segments.push(seg);
            index += 1;
        }
    }

    if segments.is_empty() {
        return Err("播放列表里没有分片".to_string());
    }
    if !body.contains("#EXT-X-ENDLIST") && !body.contains("#EXT-X-PLAYLIST-TYPE:VOD") {
        return Err("这是直播流，不支持下载".to_string());
    }
    Ok(Playlist::Media(MediaPlaylist {
        segments,
        duration,
    }))
}
