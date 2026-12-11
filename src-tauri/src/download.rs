//! 手机版离线下载引擎。
//!
//! 链路：m3u8（含 AES-128）→ 分片下载解密 → 拼成一个 TS → 交给 Android 壳里的
//! MediaExtractor/MediaMuxer 封装成单文件 MP4（不重新编码）。
//! Rust 只负责网络、解密、拼接、索引和本地 HTTP 播放；封装在 MainActivity 里做，
//! 通过 filesDir 下的 job 文件通信，避免给这个 Tauri RC 工程硬塞 JNI/插件。

use crate::hls;
use aes::Aes128;
use cbc::cipher::block_padding::Pkcs7;
use cbc::cipher::{BlockDecryptMut, KeyIvInit};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};
use url::Url;

type Aes128CbcDec = cbc::Decryptor<Aes128>;

const UA: &str = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";
const DEFAULT_SUB: &str = "Download/LibreTV";

static SEQ: AtomicU64 = AtomicU64::new(1);
static ACTIVE: AtomicUsize = AtomicUsize::new(0);
const MAX_ACTIVE: usize = 2;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerInfo {
    pub port: u16,
    pub token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadItem {
    pub id: String,
    pub title: String,
    pub episode_index: i64,
    pub episode_label: String,
    pub total_episodes: i64,
    pub source: String,
    pub cover: String,
    pub path: String,
    pub dir: String,
    pub bytes: u64,
    pub duration: f64,
    pub status: String,
    pub error: String,
    pub created_at: u64,
    pub finished_at: u64,
    pub progress: f64,
    pub speed_bps: u64,
    pub downloaded: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DownloadRequest {
    pub url: String,
    pub title: String,
    #[serde(default)]
    pub episode_index: i64,
    #[serde(default)]
    pub episode_label: String,
    #[serde(default)]
    pub total_episodes: i64,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub cover: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    pub root: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct EnvStatus {
    pub ok: bool,
    pub root: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DirListing {
    pub path: String,
    pub parent: String,
    pub dirs: Vec<DirEntry>,
}

#[derive(Clone)]
struct TaskCtl {
    cancel: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    status: Arc<Mutex<String>>,
}

struct Inner {
    items: Vec<DownloadItem>,
    tasks: HashMap<String, TaskCtl>,
    settings: Settings,
}

pub struct DownloadState {
    inner: Mutex<Inner>,
    server: Mutex<Option<ServerInfo>>,
}

impl DownloadState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(Inner {
                items: Vec::new(),
                tasks: HashMap::new(),
                settings: Settings {
                    root: String::new(),
                },
            }),
            server: Mutex::new(None),
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn data_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
}

/// Android 壳启动时把自己的 filesDir 写进 lv_home；优先用它，避免猜 Tauri 的 app_data_dir。
fn android_home(app: &AppHandle) -> PathBuf {
    let base = data_dir(app);
    for p in [base.join("lv_home"), base.join("app/lv_home")] {
        if let Ok(t) = fs::read_to_string(&p) {
            let t = t.trim().to_string();
            if t.starts_with('/') {
                return PathBuf::from(t);
            }
        }
    }
    base
}

fn cache_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_cache_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
}

fn external_root() -> PathBuf {
    if let Ok(v) = std::env::var("EXTERNAL_STORAGE") {
        if !v.trim().is_empty() {
            return PathBuf::from(v);
        }
    }
    PathBuf::from("/storage/emulated/0")
}

fn default_root() -> PathBuf {
    external_root().join(DEFAULT_SUB)
}

fn atomic_write(path: &Path, bytes: &[u8]) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let tmp = path.with_extension("tmp");
    if fs::write(&tmp, bytes).is_ok() {
        let _ = fs::rename(&tmp, path);
    }
}

fn save_items(app: &AppHandle, items: &[DownloadItem]) {
    if let Ok(text) = serde_json::to_vec(items) {
        atomic_write(&data_dir(app).join("downloads.json"), &text);
    }
}

fn save_settings(app: &AppHandle, settings: &Settings) {
    if let Ok(text) = serde_json::to_vec(settings) {
        atomic_write(&data_dir(app).join("download_settings.json"), &text);
    }
}

fn write_ipc(app: &AppHandle, name: &str, text: &str) {
    let base = data_dir(app);
    let mut dirs = vec![android_home(app), base.clone(), base.join("app")];
    dirs.sort();
    dirs.dedup();
    for dir in dirs {
        let _ = fs::create_dir_all(&dir);
        let _ = fs::write(dir.join(name), text.as_bytes());
    }
}

fn load_state(app: &AppHandle, state: &DownloadState) {
    let base = data_dir(app);
    let _ = fs::create_dir_all(&base);
    let root = fs::read_to_string(base.join("download_settings.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<Settings>(&s).ok())
        .map(|s| s.root)
        .filter(|r| !r.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(default_root);
    let mut items: Vec<DownloadItem> = fs::read_to_string(base.join("downloads.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<DownloadItem>>(&s).ok())
        .unwrap_or_default();
    for it in items.iter_mut() {
        if it.status == "done" && !Path::new(&it.path).exists() {
            it.status = "missing".to_string();
            it.error = "文件不见了".to_string();
        }
        if it.status == "processing" {
            it.status = "failed".to_string();
            it.error = "上次封装没有完成".to_string();
        } else if ["queued", "parsing", "downloading", "paused"].contains(&it.status.as_str()) {
            it.status = "failed".to_string();
            it.error = "上次下载中断，重新点下载即可".to_string();
        }
    }
    let mut inner = state.inner.lock().unwrap();
    inner.settings = Settings {
        root: root.to_string_lossy().to_string(),
    };
    inner.items = items;
    save_settings(app, &inner.settings);
    save_items(app, &inner.items);
}

pub fn init(app: &AppHandle, state: &DownloadState) {
    load_state(app, state);
    let home = android_home(app);
    let _ = fs::create_dir_all(home.join("remux"));
    let _ = fs::create_dir_all(cache_dir(app).join("dl_tmp"));
    write_ipc(app, "lv_dl_active", "{\"active\":false}");
    write_ipc(app, "lv_perm_req", "0");
}

fn sanitize(name: &str, fallback: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if out.chars().count() >= 80 {
            break;
        }
        if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\n' | '\r' | '\t') {
            out.push('_');
        } else {
            out.push(c);
        }
    }
    let trimmed = out.trim().trim_matches('.').trim().to_string();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
    }
}

fn unique_path(path: PathBuf) -> PathBuf {
    if !path.exists() {
        return path;
    }
    let parent = path.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "video".to_string());
    let ext = path
        .extension()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    for n in 2..1000 {
        let name = if ext.is_empty() {
            format!("{stem} ({n})")
        } else {
            format!("{stem} ({n}).{ext}")
        };
        let p = parent.join(name);
        if !p.exists() {
            return p;
        }
    }
    path
}

fn probe_dir(root: &Path) -> Result<(), String> {
    fs::create_dir_all(root).map_err(|e| format!("建不了下载目录：{e}"))?;
    let probe = root.join(".lv_write_test");
    fs::write(&probe, b"ok").map_err(|e| {
        format!(
            "没有写这个目录的权限（{}）。点下面的按钮去系统设置开「所有文件访问」",
            e
        )
    })?;
    let _ = fs::remove_file(&probe);
    Ok(())
}

fn emit_item(app: &AppHandle, item: &DownloadItem) {
    let _ = app.emit("lv-download", item.clone());
}

fn update_item<F: FnOnce(&mut DownloadItem)>(
    app: &AppHandle,
    state: &DownloadState,
    id: &str,
    f: F,
) -> Option<DownloadItem> {
    let mut inner = state.inner.lock().unwrap();
    let idx = inner.items.iter().position(|x| x.id == id)?;
    f(&mut inner.items[idx]);
    let item = inner.items[idx].clone();
    save_items(app, &inner.items);
    drop(inner);
    emit_item(app, &item);
    Some(item)
}

fn parse_iv_default(seq: u64) -> [u8; 16] {
    let mut iv = [0u8; 16];
    iv[8..].copy_from_slice(&seq.to_be_bytes());
    iv
}

fn decrypt_segment(key: &[u8], iv: [u8; 16], data: &[u8]) -> Result<Vec<u8>, String> {
    if key.len() != 16 {
        return Err("AES 密钥长度不对".to_string());
    }
    let mut buf = data.to_vec();
    let dec = Aes128CbcDec::new_from_slices(key, &iv).map_err(|e| format!("AES 初始化失败：{e}"))?;
    let out = dec
        .decrypt_padded_mut::<Pkcs7>(&mut buf)
        .map_err(|_| "分片解密失败".to_string())?;
    Ok(out.to_vec())
}

fn hex_token() -> String {
    let mut raw = [0u8; 16];
    let ok = fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut raw))
        .is_ok();
    if !ok {
        let t = now_ms();
        raw[..8].copy_from_slice(&t.to_le_bytes());
        raw[8..].copy_from_slice(&(std::process::id() as u64).to_le_bytes());
    }
    raw.iter().map(|b| format!("{b:02x}")).collect()
}

fn ensure_token(app: &AppHandle) -> String {
    let p = data_dir(app).join("local_token");
    if let Ok(t) = fs::read_to_string(&p) {
        let t = t.trim().to_string();
        if t.len() >= 16 {
            return t;
        }
    }
    let t = hex_token();
    atomic_write(&p, t.as_bytes());
    t
}

pub fn start_server_info(app: &AppHandle) -> ServerInfo {
    let info = ServerInfo {
        port: 0,
        token: ensure_token(app),
    };
    info
}

pub fn set_server_info(state: &DownloadState, info: ServerInfo) {
    *state.server.lock().unwrap() = Some(info);
}

pub fn server_info(state: &DownloadState) -> Option<ServerInfo> {
    state.server.lock().unwrap().clone()
}

pub fn find_file(app: &AppHandle, id: &str) -> Option<PathBuf> {
    let state = app.state::<DownloadState>();
    let inner = state.inner.lock().unwrap();
    let it = inner.items.iter().find(|x| x.id == id)?;
    if it.status != "done" {
        return None;
    }
    let p = PathBuf::from(&it.path);
    if p.exists() {
        Some(p)
    } else {
        None
    }
}

fn get_settings(state: &DownloadState) -> Settings {
    state.inner.lock().unwrap().settings.clone()
}

// ---------------- commands ----------------

#[tauri::command]
pub fn download_start(
    app: AppHandle,
    state: State<'_, DownloadState>,
    req: DownloadRequest,
) -> Result<String, String> {
    let url = req.url.trim().to_string();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("这一集不是 http(s) 地址，下载不了".to_string());
    }
    let title = req.title.trim().to_string();
    if title.is_empty() {
        return Err("缺少片名".to_string());
    }
    let settings = get_settings(&*state);
    let root = PathBuf::from(&settings.root);
    probe_dir(&root)?;

    let id = format!(
        "dl_{}_{}",
        now_ms(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    );
    let label = if req.episode_label.trim().is_empty() {
        if req.total_episodes > 1 {
            format!("第{:02}集", req.episode_index + 1)
        } else {
            String::new()
        }
    } else {
        req.episode_label.trim().to_string()
    };
    let item = DownloadItem {
        id: id.clone(),
        title: title.clone(),
        episode_index: req.episode_index,
        episode_label: label,
        total_episodes: req.total_episodes.max(0),
        source: req.source.clone(),
        cover: req.cover.clone(),
        path: String::new(),
        dir: String::new(),
        bytes: 0,
        duration: 0.0,
        status: "queued".to_string(),
        error: String::new(),
        created_at: now_ms(),
        finished_at: 0,
        progress: 0.0,
        speed_bps: 0,
        downloaded: 0,
        total_bytes: 0,
    };
    {
        let mut inner = state.inner.lock().unwrap();
        for it in inner.items.iter() {
            if it.title == title && it.episode_index == req.episode_index && (it.status == "done" || it.status == "queued" || it.status == "parsing" || it.status == "downloading" || it.status == "paused" || it.status == "processing") {
                return Err("这一集已经在下载或已下载".to_string());
            }
        }
        inner.items.insert(0, item.clone());
        inner.tasks.insert(
            id.clone(),
            TaskCtl {
                cancel: Arc::new(AtomicBool::new(false)),
                paused: Arc::new(AtomicBool::new(false)),
                status: Arc::new(Mutex::new("queued".to_string())),
            },
        );
        save_items(&app, &inner.items);
    }
    emit_item(&app, &item);
    write_ipc(
        &app,
        "lv_dl_active",
        &serde_json::json!({"active": true, "title": title, "progress": 0}).to_string(),
    );

    let handle = app.clone();
    let id2 = id.clone();
    tauri::async_runtime::spawn(async move {
        run_download(handle, id2, req).await;
    });
    Ok(id)
}

#[tauri::command]
pub fn download_list(state: State<'_, DownloadState>) -> Vec<DownloadItem> {
    let inner = state.inner.lock().unwrap();
    let mut items = inner.items.clone();
    for it in items.iter_mut() {
        if it.status == "done" && !Path::new(&it.path).exists() {
            it.status = "missing".to_string();
            it.error = "文件不见了".to_string();
        }
    }
    items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    items
}

#[tauri::command]
pub fn download_pause(app: AppHandle, state: State<'_, DownloadState>, id: String) -> Result<(), String> {
    let inner = state.inner.lock().unwrap();
    let ctl = inner.tasks.get(&id).ok_or("任务不存在")?;
    ctl.paused.store(true, Ordering::Relaxed);
    drop(inner);
    update_item(&app, &*state, &id, |it| {
        it.status = "paused".to_string();
    });
    Ok(())
}

#[tauri::command]
pub fn download_resume(app: AppHandle, state: State<'_, DownloadState>, id: String) -> Result<(), String> {
    let inner = state.inner.lock().unwrap();
    let ctl = inner.tasks.get(&id).ok_or("任务不存在")?;
    ctl.paused.store(false, Ordering::Relaxed);
    drop(inner);
    update_item(&app, &*state, &id, |it| {
        it.status = "downloading".to_string();
    });
    Ok(())
}

#[tauri::command]
pub fn download_cancel(app: AppHandle, state: State<'_, DownloadState>, id: String) -> Result<(), String> {
    let mut path = String::new();
    {
        let mut inner = state.inner.lock().unwrap();
        if let Some(ctl) = inner.tasks.get(&id) {
            ctl.cancel.store(true, Ordering::Relaxed);
            ctl.paused.store(false, Ordering::Relaxed);
        }
        if let Some(pos) = inner.items.iter().position(|x| x.id == id) {
            let it = inner.items.remove(pos);
            path = it.path.clone();
            save_items(&app, &inner.items);
        }
    }
    let cancel = android_home(&app).join("remux").join(format!("{id}.cancel"));
    let _ = fs::write(&cancel, b"1");
    if !path.is_empty() {
        let _ = fs::remove_file(&path);
    }
    Ok(())
}

#[tauri::command]
pub fn download_delete(app: AppHandle, state: State<'_, DownloadState>, id: String) -> Result<(), String> {
    let mut path = String::new();
    let mut dir = String::new();
    {
        let mut inner = state.inner.lock().unwrap();
        if let Some(ctl) = inner.tasks.get(&id) {
            ctl.cancel.store(true, Ordering::Relaxed);
        }
        if let Some(pos) = inner.items.iter().position(|x| x.id == id) {
            let it = inner.items.remove(pos);
            path = it.path.clone();
            dir = it.dir.clone();
            save_items(&app, &inner.items);
        }
    }
    let cancel = android_home(&app).join("remux").join(format!("{id}.cancel"));
    let _ = fs::write(&cancel, b"1");
    if !path.is_empty() {
        let _ = fs::remove_file(&path);
    }
    if !dir.is_empty() {
        let d = PathBuf::from(&dir);
        if d.is_dir() && fs::read_dir(&d).map(|mut r| r.next().is_none()).unwrap_or(false) {
            let _ = fs::remove_dir(&d);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn download_settings(state: State<'_, DownloadState>) -> Settings {
    get_settings(&*state)
}

#[tauri::command]
pub fn download_set_path(
    app: AppHandle,
    state: State<'_, DownloadState>,
    path: String,
) -> Result<Settings, String> {
    let p = path.trim().to_string();
    if !p.starts_with('/') {
        return Err("请选一个绝对路径".to_string());
    }
    let root = PathBuf::from(&p);
    probe_dir(&root)?;
    let settings = Settings {
        root: root.to_string_lossy().to_string(),
    };
    {
        let mut inner = state.inner.lock().unwrap();
        inner.settings = settings.clone();
        save_settings(&app, &inner.settings);
    }
    Ok(settings)
}

#[tauri::command]
pub fn download_check_env(state: State<'_, DownloadState>) -> EnvStatus {
    let root = get_settings(&*state).root;
    match probe_dir(Path::new(&root)) {
        Ok(()) => EnvStatus {
            ok: true,
            root,
            error: String::new(),
        },
        Err(e) => EnvStatus {
            ok: false,
            root,
            error: e,
        },
    }
}

#[tauri::command]
pub fn download_request_permission(app: AppHandle) -> Result<(), String> {
    write_ipc(&app, "lv_perm_req", &now_ms().to_string());
    Ok(())
}

#[tauri::command]
pub fn list_dirs(app: AppHandle, path: String) -> Result<DirListing, String> {
    let mut dir = if path.trim().is_empty() {
        default_root()
    } else {
        PathBuf::from(path.trim())
    };
    if !dir.exists() {
        dir = dir.parent().map(|p| p.to_path_buf()).unwrap_or_else(external_root);
    }
    if !dir.is_dir() {
        dir = external_root();
    }
    let mut dirs = Vec::new();
    if let Ok(rd) = fs::read_dir(&dir) {
        for ent in rd.flatten() {
            let p = ent.path();
            if !p.is_dir() {
                continue;
            }
            let name = ent.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            dirs.push(DirEntry {
                name,
                path: p.to_string_lossy().to_string(),
            });
        }
    }
    dirs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    let parent = dir
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(DirListing {
        path: dir.to_string_lossy().to_string(),
        parent,
        dirs,
    })
}

#[tauri::command]
pub fn local_server_info(state: State<'_, DownloadState>) -> Option<ServerInfo> {
    server_info(&*state)
}

#[tauri::command]
pub fn download_marker(app: AppHandle, text: String) -> Result<(), String> {
    write_ipc(&app, "lv_dl_active", &text);
    Ok(())
}

// ---------------- 下载实现 ----------------

enum RunError {
    Canceled,
    Failed(String),
}

impl From<String> for RunError {
    fn from(v: String) -> Self {
        RunError::Failed(v)
    }
}

fn set_status(app: &AppHandle, state: &DownloadState, id: &str, status: &str) {
    update_item(app, state, id, |it| {
        it.status = status.to_string();
    });
}

async fn fetch_text(client: &reqwest::Client, url: &str) -> Result<(String, String), String> {
    let resp = client
        .get(url)
        .header(reqwest::header::USER_AGENT, UA)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("取播放列表失败：{e}"))?;
    let final_url = resp.url().to_string();
    if !resp.status().is_success() {
        return Err(format!("播放列表返回 HTTP {}", resp.status().as_u16()));
    }
    let text = resp.text().await.map_err(|e| format!("读播放列表失败：{e}"))?;
    Ok((text, final_url))
}

async fn fetch_bytes(
    client: &reqwest::Client,
    url: &str,
    referer: &str,
    timeout: u64,
) -> Result<Vec<u8>, String> {
    let mut last = String::new();
    for attempt in 0..3 {
        let mut rb = client
            .get(url)
            .header(reqwest::header::USER_AGENT, UA)
            .timeout(Duration::from_secs(timeout));
        if !referer.is_empty() {
            rb = rb.header(reqwest::header::REFERER, referer);
        }
        match rb.send().await {
            Ok(resp) if resp.status().is_success() => match resp.bytes().await {
                Ok(b) => return Ok(b.to_vec()),
                Err(e) => last = format!("读分片失败：{e}"),
            },
            Ok(resp) => last = format!("分片返回 HTTP {}", resp.status().as_u16()),
            Err(e) => last = format!("分片请求失败：{e}"),
        }
        tokio::time::sleep(Duration::from_millis(400 * (attempt + 1))).await;
    }
    Err(last)
}

fn origin_of(url: &str) -> String {
    Url::parse(url)
        .ok()
        .and_then(|u| {
            let host = u.host_str()?;
            let scheme = u.scheme();
            Some(format!("{scheme}://{host}/"))
        })
        .unwrap_or_default()
}

async fn wait_remux(app: &AppHandle, id: &str, ctl: &TaskCtl) -> Result<(PathBuf, f64), RunError> {
    let dirs = [android_home(app).join("remux")];
    for _ in 0..3600 {
        if ctl.cancel.load(Ordering::Relaxed) {
            return Err(RunError::Canceled);
        }
        for d in dirs.iter() {
            let p = d.join(format!("{id}.done.json"));
            if p.exists() {
                let text = fs::read_to_string(&p).unwrap_or_default();
                let _ = fs::remove_file(&p);
                let v: serde_json::Value =
                    serde_json::from_str(&text).map_err(|e| RunError::Failed(format!("封装结果解析失败：{e}")))?;
                let ok = v.get("ok").and_then(|x| x.as_bool()).unwrap_or(false);
                if !ok {
                    let err = v
                        .get("error")
                        .and_then(|x| x.as_str())
                        .unwrap_or("封装失败");
                    return Err(RunError::Failed(err.to_string()));
                }
                let path = v
                    .get("path")
                    .and_then(|x| x.as_str())
                    .unwrap_or_default()
                    .to_string();
                let dur = v.get("duration").and_then(|x| x.as_f64()).unwrap_or(0.0);
                return Ok((PathBuf::from(path), dur));
            }
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Err(RunError::Failed("封装超时".to_string()))
}

fn write_remux_job(app: &AppHandle, id: &str, ts: &Path, mp4: &Path) -> Result<(), String> {
    let job = serde_json::json!({
        "id": id,
        "ts": ts.to_string_lossy(),
        "mp4": mp4.to_string_lossy()
    });
    let text = serde_json::to_vec(&job).map_err(|e| e.to_string())?;
    let dir = android_home(app).join("remux");
    let _ = fs::create_dir_all(&dir);
    atomic_write(&dir.join(format!("{id}.job.json")), &text);
    Ok(())
}

struct Slot;
impl Drop for Slot {
    fn drop(&mut self) {
        ACTIVE.fetch_sub(1, Ordering::Relaxed);
    }
}

async fn run_download(app: AppHandle, id: String, req: DownloadRequest) {
    let state = app.state::<DownloadState>();
    let ctl = {
        let inner = state.inner.lock().unwrap();
        match inner.tasks.get(&id) {
            Some(c) => c.clone(),
            None => return,
        }
    };
    loop {
        if ctl.cancel.load(Ordering::Relaxed) {
            state.inner.lock().unwrap().tasks.remove(&id);
            return;
        }
        if ctl.paused.load(Ordering::Relaxed) {
            tokio::time::sleep(Duration::from_millis(400)).await;
            continue;
        }
        if ACTIVE.load(Ordering::Relaxed) < MAX_ACTIVE {
            ACTIVE.fetch_add(1, Ordering::Relaxed);
            break;
        }
        tokio::time::sleep(Duration::from_millis(400)).await;
    }
    let _slot = Slot;

    let st: &DownloadState = &*state;
    set_status(&app, st, &id, "parsing");

    let result = run_inner(&app, st, &id, &req, &ctl).await;
    match result {
        Ok(()) => {
            update_item(&app, &*state, &id, |it| {
                it.status = "done".to_string();
                it.error.clear();
                it.progress = 100.0;
                it.finished_at = now_ms();
            });
            write_ipc(&app, "lv_dl_active", "{\"active\":false}");
        }
        Err(RunError::Canceled) => {
            let mut inner = state.inner.lock().unwrap();
            inner.tasks.remove(&id);
            let _ = save_items(&app, &inner.items);
            drop(inner);
            write_ipc(&app, "lv_dl_active", "{\"active\":false}");
        }
        Err(RunError::Failed(msg)) => {
            let _ = fs::remove_file(cache_dir(&app).join("dl_tmp").join(format!("{id}.ts")));
            update_item(&app, &*state, &id, |it| {
                it.status = "failed".to_string();
                it.error = msg;
            });
            write_ipc(&app, "lv_dl_active", "{\"active\":false}");
        }
    }
    let mut inner = state.inner.lock().unwrap();
    inner.tasks.remove(&id);
}

async fn run_inner(
    app: &AppHandle,
    state: &DownloadState,
    id: &str,
    req: &DownloadRequest,
    ctl: &TaskCtl,
) -> Result<(), RunError> {
    let settings = get_settings(state);
    let root = PathBuf::from(&settings.root);
    let title = sanitize(&req.title, "未命名");
    let label = if req.episode_label.trim().is_empty() {
        String::new()
    } else {
        sanitize(&req.episode_label, "第01集")
    };
    let multi = req.total_episodes > 1 || !label.is_empty();
    let show_dir = root.join(&title);
    fs::create_dir_all(&show_dir).map_err(|e| RunError::Failed(format!("建目录失败：{e}")))?;

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| RunError::Failed(format!("网络初始化失败：{e}")))?;

    let url = req.url.trim().to_string();
    let is_m3u8 = url.to_lowercase().contains(".m3u8");
    let mut media: Option<hls::MediaPlaylist> = None;
    let mut direct = false;

    if is_m3u8 {
        let (text, final_url) = fetch_text(&client, &url).await.map_err(RunError::Failed)?;
        let base = Url::parse(&final_url).map_err(|e| RunError::Failed(format!("地址不合法：{e}")))?;
        let mut parsed = hls::parse(&text, &base)?;
        if let hls::Playlist::Master(variants) = &parsed {
            let best_url = variants
                .first()
                .ok_or_else(|| RunError::Failed("没有可用清晰度".to_string()))?
                .url
                .clone();
            let (text2, final2) = fetch_text(&client, &best_url).await.map_err(RunError::Failed)?;
            let base2 = Url::parse(&final2).map_err(|e| RunError::Failed(format!("地址不合法：{e}")))?;
            parsed = hls::parse(&text2, &base2)?;
        }
        match parsed {
            hls::Playlist::Media(m) => media = Some(m),
            hls::Playlist::Master(_) => return Err(RunError::Failed("清晰度列表解析失败".to_string())),
        }
    } else {
        direct = true;
    }

    let (mp4_path, base_name) = {
        let base = if multi {
            format!("{}-{}", title, label)
        } else {
            title.clone()
        };
        (unique_path(show_dir.join(format!("{base}.mp4"))), base)
    };
    let _ = base_name;

    if direct {
        set_status(app, state, id, "downloading");
        update_item(app, state, id, |it| {
            it.path = mp4_path.to_string_lossy().to_string();
            it.dir = show_dir.to_string_lossy().to_string();
        });
        let part = mp4_path.with_extension("mp4.part");
        let mut f = fs::File::create(&part).map_err(|e| RunError::Failed(format!("建文件失败：{e}")))?;
        let mut resp = client
            .get(&url)
            .header(reqwest::header::USER_AGENT, UA)
            .send()
            .await
            .map_err(|e| RunError::Failed(format!("下载失败：{e}")))?;
        let ct = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_lowercase();
        if ct.contains("text/html") || ct.contains("application/json") {
            return Err(RunError::Failed("这个地址是网页，不是视频文件".to_string()));
        }
        let total = resp.content_length().unwrap_or(0);
        let mut got: u64 = 0;
        let mut last = Instant::now();
        while let Some(chunk) = resp.chunk().await.map_err(|e| RunError::Failed(format!("下载中断：{e}")))? {
            if ctl.cancel.load(Ordering::Relaxed) {
                let _ = fs::remove_file(&part);
                return Err(RunError::Canceled);
            }
            while ctl.paused.load(Ordering::Relaxed) {
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
            f.write_all(&chunk).map_err(|e| RunError::Failed(format!("写文件失败：{e}")))?;
            got += chunk.len() as u64;
            if last.elapsed() >= Duration::from_millis(800) {
                last = Instant::now();
                let pct = if total > 0 { (got as f64 / total as f64 * 100.0).min(99.0) } else { 0.0 };
                update_item(app, state, id, |it| {
                    it.downloaded = got;
                    it.total_bytes = total;
                    it.progress = pct;
                    it.status = "downloading".to_string();
                });
            }
        }
        let _ = fs::remove_file(&mp4_path);
        fs::rename(&part, &mp4_path).map_err(|e| RunError::Failed(format!("落盘失败：{e}")))?;
        let size = fs::metadata(&mp4_path).map(|m| m.len()).unwrap_or(0);
        update_item(app, state, id, |it| {
            it.bytes = size;
            it.downloaded = size;
            it.total_bytes = size;
            it.progress = 100.0;
        });
        let _ = app.emit("lv-download-done", id.to_string());
        return Ok(());
    }

    let media = media.unwrap();
    let total_dur = media.duration;
    let n = media.segments.len();
    set_status(app, state, id, "downloading");
    update_item(app, state, id, |it| {
        it.duration = total_dur;
        it.path = mp4_path.to_string_lossy().to_string();
        it.dir = show_dir.to_string_lossy().to_string();
    });

    let tmp_dir = cache_dir(app).join("dl_tmp");
    let _ = fs::create_dir_all(&tmp_dir);
    let ts_path = tmp_dir.join(format!("{id}.ts"));
    let mut ts = fs::File::create(&ts_path).map_err(|e| RunError::Failed(format!("建临时文件失败：{e}")))?;

    let referer = origin_of(&url);
    let mut keys: HashMap<String, Vec<u8>> = HashMap::new();
    let mut got_bytes: u64 = 0;
    let mut migrated: f64 = 0.0;
    let mut last = Instant::now();
    let started = Instant::now();

    for (i, seg) in media.segments.iter().enumerate() {
        if ctl.cancel.load(Ordering::Relaxed) {
            let _ = fs::remove_file(&ts_path);
            return Err(RunError::Canceled);
        }
        while ctl.paused.load(Ordering::Relaxed) {
            if ctl.cancel.load(Ordering::Relaxed) {
                let _ = fs::remove_file(&ts_path);
                return Err(RunError::Canceled);
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }

        let mut data = fetch_bytes(&client, &seg.url, &referer, 60)
            .await
            .map_err(RunError::Failed)?;
        if let Some(key) = &seg.key {
            let k = if let Some(v) = keys.get(&key.uri) {
                v.clone()
            } else {
                let v = fetch_bytes(&client, &key.uri, &referer, 20)
                    .await
                    .map_err(RunError::Failed)?;
                if v.len() != 16 {
                    return Err(RunError::Failed("AES 密钥不是 16 字节".to_string()));
                }
                keys.insert(key.uri.clone(), v.clone());
                v
            };
            let iv = key.iv.unwrap_or_else(|| parse_iv_default(seg.seq));
            data = decrypt_segment(&k, iv, &data)?;
        }
        ts.write_all(&data)
            .map_err(|e| RunError::Failed(format!("写临时文件失败：{e}")))?;
        got_bytes += data.len() as u64;
        migrated += seg.duration;

        if last.elapsed() >= Duration::from_millis(800) || i + 1 == n {
            last = Instant::now();
            let pct = ((i + 1) as f64 / n as f64) * 100.0;
            let speed = if started.elapsed().as_secs_f64() > 0.2 {
                (got_bytes as f64 / started.elapsed().as_secs_f64()) as u64
            } else {
                0
            };
            update_item(app, state, id, |it| {
                it.progress = pct;
                it.downloaded = got_bytes;
                it.speed_bps = speed;
                it.duration = total_dur.max(migrated);
                it.status = "downloading".to_string();
            });
            write_ipc(
                app,
                "lv_dl_active",
                &serde_json::json!({
                    "active": true,
                    "title": req.title,
                    "progress": pct.round() as i64
                })
                .to_string(),
            );
        }
    }
    let _ = ts.flush();
    drop(ts);

    set_status(app, state, id, "processing");
    write_remux_job(app, id, &ts_path, &mp4_path)?;
    let (out, dur) = wait_remux(app, id, ctl).await?;
    let _ = fs::remove_file(&ts_path);
    if !out.exists() {
        return Err(RunError::Failed("封装后没有找到 MP4".to_string()));
    }
    let size = fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
    update_item(app, state, id, |it| {
        it.path = out.to_string_lossy().to_string();
        it.bytes = size;
        it.downloaded = size;
        it.total_bytes = size;
        it.duration = if dur > 0.0 { dur } else { total_dur };
        it.progress = 100.0;
    });
    Ok(())
}

// 让 lib.rs 能在 setup 里启动 HTTP 服务后回填端口
pub fn patch_port(app: &AppHandle, port: u16) {
    let state = app.state::<DownloadState>();
    let mut s = state.server.lock().unwrap();
    if let Some(info) = s.as_mut() {
        info.port = port;
    } else {
        *s = Some(ServerInfo {
            port,
            token: ensure_token(app),
        });
    }
}
