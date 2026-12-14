mod audio;
mod download;
mod hls;
mod localserver;
mod phoneinput;
mod update;

use reqwest::header::{HeaderMap, HeaderValue, USER_AGENT, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri;
use tauri::Manager;
use once_cell::sync::Lazy; // For lazy static initialization

// --- API Configuration Structures ---

#[derive(Serialize, Deserialize, Debug, Clone)]
enum ApiType {
    Json,
    Html, // For sources where details are scraped from HTML
}

#[derive(Serialize, Deserialize, Debug, Clone)]
struct ApiSourceInfo {
    api_base_url: String,
    name: String,
    detail_base_url: Option<String>, // For HTML detail pages or different detail API base
    api_type: ApiType, // To distinguish between JSON API and HTML scraping for details
    search_path: Option<String>, // Specific search path if different from default
    detail_path: Option<String>, // Specific detail path if different from default (for JSON APIs)
    // Example: some sources might use /vodsearch instead of /api.php/provide/vod/...
}

// Using a more specific name for the map key if needed, e.g. SourceId(String)
static API_SITES_CONFIG: Lazy<HashMap<String, ApiSourceInfo>> = Lazy::new(|| {
    let mut m = HashMap::new();
    // Data from public/js/config.js API_SITES, adapted for Rust
    // Note: Detail paths for HTML sources are usually part of detail_base_url construction
    // Search paths and detail paths for JSON sources can use defaults or be overridden here
    
    // Example entry (need to populate all from config.js)
    m.insert("dyttzy".to_string(), ApiSourceInfo {
        api_base_url: "http://caiji.dyttzyapi.com".to_string(),
        name: "电影天堂资源".to_string(),
        detail_base_url: Some("http://caiji.dyttzyapi.com".to_string()), // Assuming it's JSON, or specific HTML base
        api_type: ApiType::Json, // Assuming JSON, adjust if it's HTML scraping for detail
        search_path: None, // Uses default
        detail_path: None, // Uses default
    });
    m.insert("ruyi".to_string(), ApiSourceInfo {
        api_base_url: "https://cj.rycjapi.com".to_string(),
        name: "如意资源".to_string(),
        detail_base_url: None,
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    m.insert("bfzy".to_string(), ApiSourceInfo {
        api_base_url: "https://bfzyapi.com".to_string(),
        name: "暴风资源".to_string(),
        detail_base_url: None,
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    m.insert("tyyszy".to_string(), ApiSourceInfo {
        api_base_url: "https://tyyszy.com".to_string(),
        name: "天涯资源".to_string(),
        detail_base_url: None,
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    m.insert("xiaomaomi".to_string(), ApiSourceInfo {
        api_base_url: "https://zy.xiaomaomi.cc".to_string(),
        name: "小猫咪资源".to_string(),
        detail_base_url: None,
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    m.insert("ffzy".to_string(), ApiSourceInfo { // ffzy has HTML detail
        api_base_url: "http://ffzy5.tv".to_string(),
        name: "非凡影视".to_string(),
        detail_base_url: Some("http://ffzy5.tv".to_string()), // Base for HTML detail
        api_type: ApiType::Html, // Detail is HTML
        search_path: None, // JSON search
        detail_path: Some("/index.php/vod/detail/id/{id}.html".to_string()), // Path template for HTML detail
    });
    m.insert("heimuer".to_string(), ApiSourceInfo { // heimuer has HTML detail
        api_base_url: "https://json.heimuer.xyz".to_string(),
        name: "黑木耳".to_string(),
        detail_base_url: Some("https://heimuer.tv".to_string()), // Base for HTML detail
        api_type: ApiType::Html, // Detail is HTML
        search_path: None, // JSON search
        detail_path: Some("/index.php/vod/detail/id/{id}.html".to_string()), // Path template for HTML detail
    });
    m.insert("zy360".to_string(), ApiSourceInfo {
        api_base_url: "https://360zy.com".to_string(),
        name: "360资源".to_string(),
        detail_base_url: None,
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    m.insert("wolong".to_string(), ApiSourceInfo {
        api_base_url: "https://wolongzyw.com".to_string(),
        name: "卧龙资源".to_string(),
        detail_base_url: None,
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    m.insert("hwba".to_string(), ApiSourceInfo {
        api_base_url: "https://cjhwba.com".to_string(),
        name: "华为吧资源".to_string(),
        detail_base_url: None,
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    m.insert("jisu".to_string(), ApiSourceInfo {
        api_base_url: "https://jszyapi.com".to_string(),
        name: "极速资源".to_string(),
        detail_base_url: Some("https://jszyapi.com".to_string()),
        api_type: ApiType::Json, // Assuming JSON, adjust if HTML
        search_path: None, detail_path: None,
    });
    m.insert("dbzy".to_string(), ApiSourceInfo {
        api_base_url: "https://dbzy.com".to_string(),
        name: "豆瓣资源".to_string(),
        detail_base_url: None,
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    m.insert("mozhua".to_string(), ApiSourceInfo {
        api_base_url: "https://mozhuazy.com".to_string(),
        name: "魔爪资源".to_string(),
        detail_base_url: None,
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    m.insert("mdzy".to_string(), ApiSourceInfo {
        api_base_url: "https://www.mdzyapi.com".to_string(),
        name: "魔都资源".to_string(),
        detail_base_url: None,
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    m.insert("zuid".to_string(), ApiSourceInfo {
        api_base_url: "https://api.zuidapi.com".to_string(),
        name: "最大资源".to_string(),
        detail_base_url: None,
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    m.insert("yinghua".to_string(), ApiSourceInfo {
        api_base_url: "https://m3u8.apiyhzy.com".to_string(),
        name: "樱花资源".to_string(),
        detail_base_url: None,
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    m.insert("baidu".to_string(), ApiSourceInfo {
        api_base_url: "https://api.apibdzy.com".to_string(),
        name: "百度云资源".to_string(),
        detail_base_url: None,
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    m.insert("wujin".to_string(), ApiSourceInfo {
        api_base_url: "https://api.wujinapi.me".to_string(),
        name: "无尽资源".to_string(),
        detail_base_url: None,
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    m.insert("wwzy".to_string(), ApiSourceInfo {
        api_base_url: "https://wwzy.tv".to_string(),
        name: "旺旺短剧".to_string(),
        detail_base_url: None, // Assuming JSON, adjust if HTML
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    m.insert("ikun".to_string(), ApiSourceInfo {
        api_base_url: "https://ikunzyapi.com".to_string(),
        name: "iKun资源".to_string(),
        detail_base_url: None,
        api_type: ApiType::Json,
        search_path: None, detail_path: None,
    });
    // Add other sources from config.js here...
    m
});

struct ApiPathConfig {
    search: String,
    // detail_json: String, // For JSON detail APIs // Commented out to avoid dead_code warning for now
    // HTML detail paths are part of ApiSourceInfo.detail_path_template
}

static API_PATH_DEFAULTS: Lazy<ApiPathConfig> = Lazy::new(|| ApiPathConfig {
    search: "/api.php/provide/vod/?ac=videolist&wd=".to_string(),
    // detail_json: "/api.php/provide/vod/?ac=videolist&ids=".to_string(), // Commented out
});

// --- End API Configuration Structures ---

// --- New Tauri Commands for API access ---

#[derive(Serialize, Deserialize, Debug)]
struct SearchResultItem {
    // Define fields based on what the JS expects in the 'list' array
    // e.g., vod_id, vod_name, vod_pic, type_name, vod_remarks, etc.
    // For now, we'll assume the body from make_http_request is a JSON string
    // that the frontend can parse directly. If we need to process it in Rust,
    // we'd define more specific structs here.
    // This command will return the raw JSON string body for now.
}

#[derive(Serialize, Deserialize, Debug)]
struct SearchResponse {
    code: u16,
    msg: Option<String>,
    list: serde_json::Value, // Assuming list can be any array of objects
                             // Or define a Vec<SearchResultItem> if item structure is fixed
}


#[tauri::command]
async fn search_videos(
    query: String,
    source_id: String,
    custom_api_url: Option<String>,
) -> Result<String, HttpError> {
    let source_info: ApiSourceInfo;
    let base_url: String;

    if source_id == "custom" {
        match custom_api_url {
            Some(url) => {
                base_url = url;
                // For custom, we might not have a full ApiSourceInfo,
                // or we create a temporary one.
                // For now, assume custom sources use default paths.
                source_info = ApiSourceInfo {
                    api_base_url: base_url.clone(),
                    name: "Custom".to_string(),
                    detail_base_url: None,
                    api_type: ApiType::Json, // Assume custom is JSON for search
                    search_path: None,
                    detail_path: None,
                };
            }
            None => {
                return Err(HttpError {
                    error: "Custom source selected but no API URL provided".to_string(),
                    details: None,
                });
            }
        }
    } else {
        match API_SITES_CONFIG.get(&source_id) {
            Some(info) => {
                source_info = info.clone();
                base_url = source_info.api_base_url.clone();
            }
            None => {
                return Err(HttpError {
                    error: format!("Unknown source_id: {}", source_id),
                    details: None,
                });
            }
        }
    }

    let search_path_template = source_info.search_path.as_deref().unwrap_or(&API_PATH_DEFAULTS.search);
    // Ensure query is URL encoded
    let encoded_query = urlencoding::encode(&query);
    let full_url = format!("{}{}{}", base_url, search_path_template, encoded_query);

    // Prepare headers - use defaults from API_CONFIG in JS for now
    // Later, API_CONFIG.search.headers can also be moved to Rust
    let mut headers = HashMap::new();
    headers.insert("User-Agent".to_string(), "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36".to_string());
    headers.insert("Accept".to_string(), "application/json".to_string());
    
    let http_options = HttpRequestOptions {
        url: full_url,
        method: Some("GET".to_string()),
        headers: Some(headers),
        body: None,
        timeout_secs: Some(20), // Default timeout
        response_as_text: Some(true), // Get raw body to pass to JS
        max_bytes: None,
        discard_body: None,
    };

    match make_http_request(http_options).await {
        Ok(http_response) => {
            if http_response.status >= 200 && http_response.status < 300 {
                // The JS side expects a JSON string that it will parse.
                // The body from make_http_request is already a String.
                // We need to ensure this string is a valid JSON that the frontend expects.
                // For now, we directly return the body.
                // The JS `handleSingleSourceSearch` adds source_name and source_code to each item.
                // This logic might need to be replicated here if we return a parsed struct,
                // or the JS can continue doing that after receiving the list.
                // To match the JS function's return { code: 200, list: ... },
                // we might need to parse here and re-serialize, or adjust JS.
                // For now, let's assume the body is the JSON string the JS handler would have produced
                // for the "list" part, and JS will wrap it.
                // OR, more simply, return the raw body and let JS parse it.
                // The original JS `handleSingleSourceSearch` returns JSON.stringify({ code: 200, list: responseData.list || [] });
                // So, if make_http_request's body is the direct API JSON, we might need to parse it,
                // extract the list, and then re-wrap.

                // Directly return the body string as per our design.
                // JS side (handleSingleSourceSearch) will parse this JSON string.
                Ok(http_response.body)
            } else {
                Err(HttpError {
                    error: format!("API request failed with status: {}", http_response.status),
                    details: Some(http_response.body),
                })
            }
        }
        Err(e) => Err(e), // Propagate error from make_http_request
    }
}


// --- End New Tauri Commands ---


#[derive(Serialize, Deserialize, Debug)]
pub struct HttpRequestOptions {
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
    body: Option<serde_json::Value>,
    timeout_secs: Option<u64>,
    response_as_text: Option<bool>, // New field
    /// 只读取前 N 字节就断开（测速用）；None 表示读完整 body
    max_bytes: Option<u64>,
    /// 丢弃 body 内容，只回字节数与耗时（测速用，避免二进制过桥）
    discard_body: Option<bool>,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct HttpResponse {
    status: u16,
    headers: HashMap<String, String>,
    body: String,
    /// 实际读到的字节数（测速时可能被 max_bytes 截断）
    bytes_read: u64,
    /// 从发出请求到读完的耗时（毫秒）
    elapsed_ms: u64,
    /// 首个数据块到达的耗时（毫秒），即首字节时间
    ttfb_ms: u64,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct HttpError {
    error: String,
    details: Option<String>,
}


// ---------- 图片代理（绕豆瓣图床防盗链：必须带 Referer） ----------
fn b64_encode(input: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        out.push(T[(b0 >> 2) as usize] as char);
        out.push(T[(((b0 & 0b11) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 { out.push(T[(((b1 & 0b1111) << 2) | (b2 >> 6)) as usize] as char); } else { out.push('='); }
        if chunk.len() > 2 { out.push(T[(b2 & 0b111111) as usize] as char); } else { out.push('='); }
    }
    out
}

#[derive(Serialize, Deserialize, Debug)]
pub struct ImageResponse {
    content_type: String,
    data_b64: String,
}

#[tauri::command]
async fn fetch_image(url: String, referer: Option<String>) -> Result<ImageResponse, HttpError> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| HttpError { error: "image client build failed".to_string(), details: Some(e.to_string()) })?;

    let mut req = client.get(&url).header(
        USER_AGENT,
        HeaderValue::from_static("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36"),
    );
    if let Some(r) = referer {
        if let Ok(v) = HeaderValue::from_str(&r) {
            req = req.header(reqwest::header::REFERER, v);
        }
    }

    let resp = req.send().await.map_err(|e| HttpError { error: "image request failed".to_string(), details: Some(e.to_string()) })?;
    let status = resp.status().as_u16();
    let ct = resp.headers().get(CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("image/jpeg").to_string();
    if status >= 400 {
        return Err(HttpError { error: format!("image status {}", status), details: None });
    }
    let bytes = resp.bytes().await.map_err(|e| HttpError { error: "image read failed".to_string(), details: Some(e.to_string()) })?;
    if bytes.len() > 6 * 1024 * 1024 {
        return Err(HttpError { error: "image too large".to_string(), details: None });
    }
    Ok(ImageResponse { content_type: ct, data_b64: b64_encode(&bytes) })
}


// ---------- 通知原生层切换 UI 模式（全屏/普通）----------
#[tauri::command]
fn set_ui_mode(app: tauri::AppHandle, mode: String) -> Result<String, String> {
    use std::io::Write;
    use tauri::Manager;
    let mut info = String::new();
    let dir = match app.path().app_data_dir() {
        Ok(d) => d,
        Err(e) => {
            return Ok(format!("dirErr={}", e));
        }
    };
    info.push_str(&format!("dir={};", dir.display()));
    let mut written = 0;
    for d in [dir.clone(), dir.join("app")] {
        let _ = std::fs::create_dir_all(&d);
        if let Ok(mut f) = std::fs::File::create(d.join("ui_mode")) {
            if f.write_all(mode.as_bytes()).is_ok() {
                written += 1;
            }
        }
    }
    info.push_str(&format!("written={};msg={}", written, mode));
    Ok(info)
}

// ---------- 电视端手机扫码输入 ----------
#[tauri::command]
fn phone_input_info() -> Result<phoneinput::PhoneInputInfo, String> {
    phoneinput::info()
}

#[tauri::command]
fn phone_input_take() -> Option<String> {
    phoneinput::take()
}

// ---------- 性能诊断导出：写一份纯文本到应用专属外部目录，adb 可直接 pull ----------
#[tauri::command]
fn perf_dump(app: tauri::AppHandle, text: String) -> Result<String, String> {
    use tauri::Manager;
    let pkg = app.config().identifier.clone();
    let env_root = std::env::var("EXTERNAL_STORAGE")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| "/storage/emulated/0".to_string());
    let candidates = [
        format!("{}/Download/LibreTV", env_root),
        "/storage/emulated/0/Download/LibreTV".to_string(),
        format!("{}/Android/data/{}/files", env_root, pkg),
        format!("/storage/emulated/0/Android/data/{}/files", pkg),
        /* 4.3.0：Android 10+ 分区存储下，前四个目录在电视上全都 mkdir 不了（无存储权限），
           导出会整个失败。最后兜底到应用自己的数据目录，路径随值回给 toast。 */
        app.path()
            .app_data_dir()
            .map(|d| d.to_string_lossy().to_string())
            .unwrap_or_default(),
    ];
    let mut last = String::new();
    for base in candidates.iter() {
        if base.is_empty() {
            continue;
        }
        let dir = std::path::PathBuf::from(base);
        if std::fs::create_dir_all(&dir).is_err() {
            last = format!("mkdir failed: {}", base);
            continue;
        }
        let p = dir.join("lvperf.json");
        match std::fs::write(&p, text.as_bytes()) {
            Ok(_) => return Ok(p.to_string_lossy().to_string()),
            Err(e) => last = format!("write {}: {}", p.display(), e),
        }
    }
    Err(last)
}

#[tauri::command]
async fn make_http_request(options: HttpRequestOptions) -> Result<HttpResponse, HttpError> { // Removed pub
    log::debug!("[Rust] make_http_request called with URL: {}, Method: {:?}, Headers: {:?}, Timeout: {:?}", 
        options.url, 
        options.method, 
        options.headers, 
        options.timeout_secs
    );

    let client_builder = reqwest::Client::builder();
    
    let timeout_duration = std::time::Duration::from_secs(options.timeout_secs.unwrap_or(20));
    let client = client_builder
        .timeout(timeout_duration)
        .build()
        .map_err(|e| HttpError { error: "Failed to build HTTP client".to_string(), details: Some(e.to_string()) })?;

    let method_str = options.method.unwrap_or_else(|| "GET".to_string());
    let method_for_reqwest = match method_str.to_uppercase().as_str() {
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        "DELETE" => reqwest::Method::DELETE,
        "PATCH" => reqwest::Method::PATCH,
        _ => reqwest::Method::GET,
    };

    let mut request_builder = client.request(method_for_reqwest.clone(), &options.url);

    let mut req_headers = HeaderMap::new();
    req_headers.insert(USER_AGENT, HeaderValue::from_static("LibreTV-TauriApp/1.0"));

    if let Some(h) = options.headers {
        for (key, value) in h {
            if let Ok(header_name) = reqwest::header::HeaderName::from_bytes(key.as_bytes()) {
                if let Ok(header_value) = HeaderValue::from_str(&value) {
                    req_headers.insert(header_name, header_value);
                } else {
                    eprintln!("Invalid header value for {}: {}", key, value);
                }
            } else {
                 eprintln!("Invalid header name: {}", key);
            }
        }
    }
    request_builder = request_builder.headers(req_headers.clone());

    if let Some(body_value) = options.body {
        let content_type_is_json = req_headers
            .get(CONTENT_TYPE)
            .map_or(false, |ct| ct.to_str().unwrap_or("").contains("application/json"));

        if method_str.eq_ignore_ascii_case("POST") || method_str.eq_ignore_ascii_case("PUT") || method_str.eq_ignore_ascii_case("PATCH") { // Removed unnecessary parentheses
            if content_type_is_json {
                 request_builder = request_builder.json(&body_value);
            } else if let Some(body_str) = body_value.as_str() {
                 request_builder = request_builder.body(body_str.to_string());
            } else {
                 request_builder = request_builder.body(body_value.to_string());
            }
        }
    }
    
    match request_builder.send().await {
        Ok(mut response) => {
            let status = response.status().as_u16();
            let mut resp_headers = HashMap::new();
            for (key, value) in response.headers().iter() {
                if let Ok(val_str) = value.to_str() {
                    resp_headers.insert(key.as_str().to_string(), val_str.to_string());
                }
            }
            let started = std::time::Instant::now();

            // 测速/截断模式：流式读到 max_bytes 就断开，只回计数，不把二进制塞进 JSON
            let max_bytes = options.max_bytes;
            let discard = options.discard_body.unwrap_or(false);
            if max_bytes.is_some() || discard {
                let limit = max_bytes.unwrap_or(u64::MAX);
                let mut bytes_read: u64 = 0;
                let mut body = String::new();
                let mut ttfb_ms: u64 = 0;
                loop {
                    match response.chunk().await {
                        Ok(Some(chunk)) => {
                            if ttfb_ms == 0 && !chunk.is_empty() {
                                ttfb_ms = started.elapsed().as_millis() as u64;
                            }
                            bytes_read += chunk.len() as u64;
                            if !discard && body.len() < 8192 {
                                let raw: &[u8] = chunk.as_ref();
                                let take = raw.len().min(8192);
                                body.push_str(&String::from_utf8_lossy(&raw[..take]));
                            }
                            if bytes_read >= limit {
                                break;
                            }
                        }
                        Ok(None) => break,
                        Err(e) => {
                            // 已经读到数据但中途被服务器断开：按已读字节算，不当失败
                            if bytes_read > 0 && discard {
                                break;
                            }
                            log::warn!("[Rust] make_http_request chunk error for URL: {}. Error: {}", options.url, e);
                            return Err(HttpError { error: "Failed to read response body".to_string(), details: Some(e.to_string()) });
                        }
                    }
                }
                let elapsed_ms = started.elapsed().as_millis() as u64;
                log::debug!("[Rust] make_http_request(stream) URL: {} status: {} bytes: {} ttfb: {}ms total: {}ms", options.url, status, bytes_read, ttfb_ms, elapsed_ms);
                return Ok(HttpResponse {
                    status,
                    headers: resp_headers,
                    body,
                    bytes_read,
                    elapsed_ms,
                    ttfb_ms,
                });
            }

            match response.text().await {
                Ok(text_body) => {
                    log::debug!("[Rust] make_http_request successful for URL: {}. Status: {}. Response body (first 100 chars): {:.100}", options.url, status, text_body);
                    let elapsed_ms = started.elapsed().as_millis() as u64;
                    let bytes_read = text_body.as_bytes().len() as u64;
                    Ok(HttpResponse {
                        status,
                        headers: resp_headers,
                        body: text_body,
                        bytes_read,
                        elapsed_ms,
                        ttfb_ms: 0,
                    })
                },
                Err(e) => {
                    log::error!("[Rust] make_http_request failed to read response body for URL: {}. Error: {}", options.url, e);
                    Err(HttpError { error: "Failed to read response body".to_string(), details: Some(e.to_string()) })
                }
            }
        }
        Err(e) => {
            log::error!("[Rust] make_http_request failed for URL: {}. Error: {}", options.url, e);
            let error_details = e.to_string();
            let error_type = if e.is_timeout() { "Request timed out".to_string() }
                else if e.is_connect() { "Connection error".to_string() }
                else if e.is_builder() { "Request builder error".to_string() }
                else if e.is_redirect() { "Redirect policy error".to_string() }
                else if e.is_status() { format!("HTTP status error: {}", e.status().map_or_else(|| "Unknown".to_string(), |s| s.as_u16().to_string())) }
                else if e.is_body() { "Response body error".to_string() }
                else if e.is_decode() { "Response decoding error".to_string() }
                else { "HTTP request failed".to_string() };
            Err(HttpError { error: error_type, details: Some(error_details) })
        }
    }
}

// use tauri_plugin_log::{Builder, Target}; // Temporarily commented out

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  // let mut log_builder = Builder::default(); // Temporarily commented out
  // log_builder = log_builder.target(Target::Stdout); // Temporarily commented out
  // log_builder = log_builder.target(Target::Webview); // Temporarily commented out
  // #[cfg(target_os = "android")]
  // {
    // log_builder = log_builder.target(Target::Os); // Temporarily commented out
  // }
  
  tauri::Builder::default()
    .manage(download::DownloadState::new())
    // .plugin( // Temporarily commented out
        // log_builder
            // .level(log::LevelFilter::Debug) 
            // .build()
    // )
    .invoke_handler(tauri::generate_handler![
        make_http_request,
        fetch_image,
        set_ui_mode,
        perf_dump,
        search_videos,
        download::download_start,
        download::download_list,
        download::download_pause,
        download::download_resume,
        download::download_cancel,
        download::download_delete,
        download::download_settings,
        download::download_set_path,
        download::download_set_quality,
        download::download_notify_state,
        download::download_notify_request,
        download::download_notify_settings,
        download::download_check_env,
        download::download_request_permission,
        download::list_dirs,
        download::local_server_info,
        download::download_marker,
        phone_input_info,
        phone_input_take,
        update::update_state,
        update::update_download,
        update::update_install,
        update::update_cancel,
        update::update_clear,
        audio::audio_volume_get,
        audio::audio_volume_set
    ])
    .setup(|app| {
      let handle = app.handle().clone();
      let state = handle.state::<download::DownloadState>();
      download::init(&handle, &*state);
      drop(state);
      let info = localserver::start(handle.clone());
      let state = handle.state::<download::DownloadState>();
      download::set_server_info(&*state, info);
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}
