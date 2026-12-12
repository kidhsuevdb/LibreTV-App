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
    /// 原始播放地址（分享页或 m3u8），续传时重新解析用
    #[serde(default)]
    pub url: String,
    /// auto | best：这次下载选的清晰度策略
    #[serde(default)]
    pub quality: String,
    /// 已完成分片数 / 总片数
    #[serde(default)]
    pub seg_done: i64,
    #[serde(default)]
    pub seg_total: i64,
    /// 预计剩余秒数
    #[serde(default)]
    pub eta_secs: u64,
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
    /// auto = ≤720p 里最高一档；best = 最高码率
    #[serde(default = "default_quality")]
    pub quality: String,
}

fn default_quality() -> String {
    "auto".to_string()
}

#[derive(Debug, Clone, Serialize)]
pub struct NotifyState {
    pub enabled: bool,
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
                    quality: default_quality(),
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
    let saved: Option<Settings> = fs::read_to_string(base.join("download_settings.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<Settings>(&s).ok());
    let root = saved
        .as_ref()
        .map(|s| s.root.clone())
        .filter(|r| !r.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(default_root);
    let quality = saved
        .as_ref()
        .map(|s| s.quality.clone())
        .filter(|q| q == "auto" || q == "best")
        .unwrap_or_else(default_quality);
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
            it.error = "上次封装没有完成，点继续重试".to_string();
        } else if ["queued", "parsing", "downloading", "paused"].contains(&it.status.as_str()) {
            if it.url.is_empty() {
                it.status = "failed".to_string();
                it.error = "旧版本任务不能续传，重新点下载".to_string();
            } else {
                it.status = "paused".to_string();
                it.error = "上次下载被打断，点继续接着下".to_string();
            }
        }
    }
    let mut inner = state.inner.lock().unwrap();
    inner.settings = Settings {
        root: root.to_string_lossy().to_string(),
        quality,
    };
    inner.items = items;
    save_settings(app, &inner.settings);
    save_items(app, &inner.items);
}

pub fn init(app: &AppHandle, state: &DownloadState) {
    load_state(app, state);
    cleanup_orphans(app, state);
    let home = android_home(app);
    let _ = fs::create_dir_all(home.join("remux"));
    let _ = fs::create_dir_all(cache_dir(app).join("dl_tmp"));
    write_ipc(app, "lv_dl_active", "{\"active\":false}");
    write_ipc(app, "lv_perm_req", "0");
    let _ = fs::remove_file(android_home(app).join("lv_dl_cmd"));
    let _ = fs::remove_file(data_dir(app).join("lv_dl_cmd"));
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

// ---------------- 分片临时目录 / 通知标记 ----------------

fn part_dir(app: &AppHandle, id: &str) -> PathBuf {
    cache_dir(app).join("dl_tmp").join(id)
}

fn count_parts(app: &AppHandle, id: &str) -> (usize, u64) {
    let mut n = 0usize;
    let mut bytes = 0u64;
    if let Ok(rd) = fs::read_dir(part_dir(app, id)) {
        for ent in rd.flatten() {
            let p = ent.path();
            if p.extension().map(|x| x == "part").unwrap_or(false) {
                n += 1;
                bytes += fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    (n, bytes)
}

fn clear_parts(app: &AppHandle, id: &str) {
    let _ = fs::remove_dir_all(part_dir(app, id));
    let _ = fs::remove_file(cache_dir(app).join("dl_tmp").join(format!("{id}.ts")));
}

fn active_count(state: &DownloadState) -> usize {
    let inner = state.inner.lock().unwrap();
    inner
        .items
        .iter()
        .filter(|x| ["queued", "parsing", "downloading", "processing"].contains(&x.status.as_str()))
        .count()
}

fn write_active_item(app: &AppHandle, state: &DownloadState, item: &DownloadItem, paused: bool) {
    let count = active_count(state).max(1);
    let j = serde_json::json!({
        "active": true,
        "id": item.id,
        "title": item.title,
        "label": item.episode_label,
        "progress": item.progress.round() as i64,
        "speed": item.speed_bps,
        "eta": item.eta_secs,
        "paused": paused,
        "count": count,
    });
    write_ipc(app, "lv_dl_active", &j.to_string());
}

/// 有任务在跑就写它，否则关掉通知；避免 A 下完把 B 的通知一起关掉。
fn refresh_active(app: &AppHandle, state: &DownloadState) {
    let snap = {
        let inner = state.inner.lock().unwrap();
        inner
            .items
            .iter()
            .find(|x| ["queued", "parsing", "downloading", "paused", "processing"].contains(&x.status.as_str()))
            .cloned()
    };
    match snap {
        Some(it) => {
            let paused = it.status == "paused" || it.status == "processing";
            write_active_item(app, state, &it, paused);
        }
        None => write_ipc(app, "lv_dl_active", "{\"active\":false}"),
    }
}

fn task_req(it: &DownloadItem) -> DownloadRequest {
    DownloadRequest {
        url: it.url.clone(),
        title: it.title.clone(),
        episode_index: it.episode_index,
        episode_label: it.episode_label.clone(),
        total_episodes: it.total_episodes,
        source: it.source.clone(),
        cover: it.cover.clone(),
    }
}

fn spawn_task(app: &AppHandle, state: &DownloadState, id: String, req: DownloadRequest) {
    {
        let mut inner = state.inner.lock().unwrap();
        inner.tasks.insert(
            id.clone(),
            TaskCtl {
                cancel: Arc::new(AtomicBool::new(false)),
                paused: Arc::new(AtomicBool::new(false)),
                status: Arc::new(Mutex::new("queued".to_string())),
            },
        );
    }
    update_item(app, state, &id, |it| {
        it.status = "queued".to_string();
        it.speed_bps = 0;
        it.eta_secs = 0;
        it.error.clear();
    });
    let handle = app.clone();
    let id2 = id.clone();
    tauri::async_runtime::spawn(async move {
        run_download(handle, id2, req).await;
    });
}

/// 选清晰度：best = 最高码率；auto = ≤720p 里码率最高的一档（没分辨率就按 2.4Mbps 卡）。
fn pick_variant<'a>(variants: &'a [hls::Variant], quality: &str) -> &'a hls::Variant {
    if quality == "best" {
        return &variants[0];
    }
    let mut pick: Option<&hls::Variant> = None;
    for v in variants {
        let fits = if v.height > 0 {
            v.height <= 720
        } else {
            v.bandwidth > 0 && v.bandwidth <= 2_400_000
        };
        if fits && pick.map(|p| v.bandwidth > p.bandwidth).unwrap_or(true) {
            pick = Some(v);
        }
    }
    pick.unwrap_or_else(|| variants.last().unwrap_or(&variants[0]))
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
        url: url.clone(),
        quality: settings.quality.clone(),
        seg_done: 0,
        seg_total: 0,
        eta_secs: 0,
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
    let mut exists = false;
    {
        let inner = state.inner.lock().unwrap();
        exists = inner.items.iter().any(|x| x.id == id);
        if let Some(ctl) = inner.tasks.get(&id) {
            ctl.paused.store(true, Ordering::Relaxed);
        }
    }
    if !exists {
        return Err("任务不存在".to_string());
    }
    update_item(&app, &*state, &id, |it| {
        it.status = "paused".to_string();
        it.speed_bps = 0;
        it.eta_secs = 0;
    });
    refresh_active(&app, &*state);
    Ok(())
}

#[tauri::command]
pub fn download_resume(app: AppHandle, state: State<'_, DownloadState>, id: String) -> Result<(), String> {
    let mut req: Option<DownloadRequest> = None;
    {
        let inner = state.inner.lock().unwrap();
        if let Some(ctl) = inner.tasks.get(&id) {
            ctl.paused.store(false, Ordering::Relaxed);
            ctl.cancel.store(false, Ordering::Relaxed);
            drop(inner);
            update_item(&app, &*state, &id, |it| {
                it.status = "downloading".to_string();
                it.error.clear();
            });
            refresh_active(&app, &*state);
            return Ok(());
        }
        let it = inner.items.iter().find(|x| x.id == id).ok_or("任务不存在")?;
        if it.status == "done" || it.status == "missing" {
            return Err("这一集已经下完了".to_string());
        }
        if it.url.trim().is_empty() {
            return Err("旧版本任务不能续传，重新点下载".to_string());
        }
        req = Some(task_req(it));
    }
    if let Some(req) = req {
        spawn_task(&app, &*state, id, req);
    }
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
    clear_parts(&app, &id);
    if !path.is_empty() {
        let _ = fs::remove_file(&path);
    }
    refresh_active(&app, &*state);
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
    clear_parts(&app, &id);
    refresh_active(&app, &*state);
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
        quality: get_settings(&*state).quality,
    };
    {
        let mut inner = state.inner.lock().unwrap();
        inner.settings = settings.clone();
        save_settings(&app, &inner.settings);
    }
    Ok(settings)
}

#[tauri::command]
pub fn download_set_quality(
    app: AppHandle,
    state: State<'_, DownloadState>,
    quality: String,
) -> Result<Settings, String> {
    let q = if quality == "best" { "best" } else { "auto" }.to_string();
    let mut inner = state.inner.lock().unwrap();
    inner.settings.quality = q;
    let out = inner.settings.clone();
    save_settings(&app, &inner.settings);
    Ok(out)
}

/// 通知权限状态：Android 壳把 areNotificationsEnabled() 写到 lv_notify_state（1/0）。
#[tauri::command]
pub fn download_notify_state(app: AppHandle) -> NotifyState {
    let mut enabled = true;
    for p in [
        android_home(&app).join("lv_notify_state"),
        data_dir(&app).join("lv_notify_state"),
    ] {
        if let Ok(t) = fs::read_to_string(&p) {
            enabled = t.trim() == "1";
            break;
        }
    }
    NotifyState { enabled }
}

/// 让 Android 壳去申请 POST_NOTIFICATIONS（下载前由页面先解释再调）。
#[tauri::command]
pub fn download_notify_request(app: AppHandle) -> Result<(), String> {
    write_ipc(&app, "lv_notify_req", &now_ms().to_string());
    Ok(())
}

/// 打开本应用的通知设置页（权限被拒后从下载中心去开）。
#[tauri::command]
pub fn download_notify_settings(app: AppHandle) -> Result<(), String> {
    write_ipc(&app, "lv_notify_settings", &now_ms().to_string());
    Ok(())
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
    let started = Instant::now();
    let mut saw_progress = false;
    let mut last_progress_at = Instant::now();
    let mut last_pmtime = 0u64;
    for _ in 0..3600 {
        if ctl.cancel.load(Ordering::Relaxed) {
            return Err(RunError::Canceled);
        }
        let mut job_seen = false;
        let mut pmtime = 0u64;
        for d in dirs.iter() {
            let done = d.join(format!("{id}.done.json"));
            if done.exists() {
                let text = fs::read_to_string(&done).unwrap_or_default();
                let _ = fs::remove_file(&done);
                let v: serde_json::Value = serde_json::from_str(&text)
                    .map_err(|e| RunError::Failed(format!("封装结果解析失败：{e}")))?;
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
            if d.join(format!("{id}.job.json")).exists() {
                job_seen = true;
            }
            if let Ok(m) = fs::metadata(d.join(format!("{id}.progress"))) {
                if let Ok(t) = m.modified() {
                    if let Ok(d2) = t.duration_since(UNIX_EPOCH) {
                        pmtime = d2.as_secs();
                    }
                }
            }
        }
        if pmtime > 0 && pmtime != last_pmtime {
            last_pmtime = pmtime;
            last_progress_at = Instant::now();
            saw_progress = true;
        }
        // 90 秒还没人接走 job：安卓壳没在轮询（3.7.0 的目录错位就是这样），别干等 30 分钟
        if !saw_progress && job_seen && started.elapsed() > Duration::from_secs(90) {
            return Err(RunError::Failed(
                "封装服务没接上（job 一直没人处理），请更新到最新版本再试".to_string(),
            ));
        }
        // job 已被取走但迟迟没有结果
        if !saw_progress && !job_seen && started.elapsed() > Duration::from_secs(120) {
            return Err(RunError::Failed(
                "封装进程没有写回结果，点重试即可".to_string(),
            ));
        }
        if saw_progress && last_progress_at.elapsed() > Duration::from_secs(120) {
            return Err(RunError::Failed(
                "封装停住超过 2 分钟，已中止".to_string(),
            ));
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Err(RunError::Failed("封装超时（30 分钟）".to_string()))
}

fn cleanup_orphans(app: &AppHandle, state: &DownloadState) {
    let keep: std::collections::HashSet<String> = {
        let inner = state.inner.lock().unwrap();
        inner
            .items
            .iter()
            .filter(|x| {
                ["queued", "parsing", "downloading", "paused", "processing"]
                    .contains(&x.status.as_str())
            })
            .map(|x| x.id.clone())
            .collect()
    };
    for dir in [android_home(app).join("remux"), data_dir(app).join("remux")] {
        if let Ok(rd) = fs::read_dir(&dir) {
            for ent in rd.flatten() {
                let p = ent.path();
                let name = ent.file_name().to_string_lossy().to_string();
                let id = name.split('.').next().unwrap_or("").to_string();
                if id.is_empty() || keep.contains(&id) {
                    continue;
                }
                let _ = fs::remove_file(&p);
            }
        }
    }
    let tmp = cache_dir(app).join("dl_tmp");
    if let Ok(rd) = fs::read_dir(&tmp) {
        for ent in rd.flatten() {
            let p = ent.path();
            let name = ent.file_name().to_string_lossy().to_string();
            let id = name.split('.').next().unwrap_or("").to_string();
            if id.is_empty() || keep.contains(&id) {
                continue;
            }
            if p.is_dir() {
                let _ = fs::remove_dir_all(&p);
            } else {
                let _ = fs::remove_file(&p);
            }
        }
    }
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
            clear_parts(&app, &id);
            let mut inner = state.inner.lock().unwrap();
            inner.items.retain(|x| x.id != id);
            inner.tasks.remove(&id);
            let _ = save_items(&app, &inner.items);
            drop(inner);
            refresh_active(&app, &*state);
            return;
        }
        if let Some(act) = read_cmd(&app, &id) {
            match act.as_str() {
                "pause" => {
                    ctl.paused.store(true, Ordering::Relaxed);
                    update_item(&app, &*state, &id, |it| {
                        it.status = "paused".to_string();
                    });
                    refresh_active(&app, &*state);
                }
                "resume" => {
                    ctl.paused.store(false, Ordering::Relaxed);
                    update_item(&app, &*state, &id, |it| {
                        it.status = "downloading".to_string();
                        it.error.clear();
                    });
                    refresh_active(&app, &*state);
                }
                "cancel" => ctl.cancel.store(true, Ordering::Relaxed),
                _ => {}
            }
        }
        if ctl.paused.load(Ordering::Relaxed) {
            tokio::time::sleep(Duration::from_millis(300)).await;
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
    refresh_active(&app, st);

    let result = run_inner(&app, st, &id, &req, &ctl).await;
    match result {
        Ok(()) => {
            update_item(&app, &*state, &id, |it| {
                it.status = "done".to_string();
                it.error.clear();
                it.progress = 100.0;
                it.speed_bps = 0;
                it.eta_secs = 0;
                it.finished_at = now_ms();
            });
            clear_parts(&app, &id);
        }
        Err(RunError::Canceled) => {
            clear_parts(&app, &id);
            let mut inner = state.inner.lock().unwrap();
            inner.items.retain(|x| x.id != id);
            inner.tasks.remove(&id);
            let _ = save_items(&app, &inner.items);
        }
        Err(RunError::Failed(msg)) => {
            update_item(&app, &*state, &id, |it| {
                it.status = "failed".to_string();
                it.error = msg;
                it.speed_bps = 0;
                it.eta_secs = 0;
            });
        }
    }
    {
        let mut inner = state.inner.lock().unwrap();
        inner.tasks.remove(&id);
    }
    refresh_active(&app, &*state);
}

const SEG_WORKERS: usize = 4;

struct SegWorker {
    app: AppHandle,
    id: String,
    client: reqwest::Client,
    segs: Arc<Vec<hls::Segment>>,
    dir: PathBuf,
    referer: String,
    keys: Arc<Mutex<HashMap<String, Vec<u8>>>>,
    ctl: TaskCtl,
    next: Arc<AtomicUsize>,
    done: Arc<AtomicUsize>,
    bytes: Arc<AtomicU64>,
    base_bytes: u64,
    started: Instant,
    emit_ms: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
    n: usize,
    total_dur: f64,
}

/// 通知栏动作文件：只处理写给自己这个任务的命令。
fn read_cmd(app: &AppHandle, id: &str) -> Option<String> {
    let paths = [
        android_home(app).join("lv_dl_cmd"),
        data_dir(app).join("lv_dl_cmd"),
    ];
    let mut hit: Option<(PathBuf, String)> = None;
    for p in paths.iter() {
        if let Ok(t) = fs::read_to_string(p) {
            hit = Some((p.clone(), t));
            break;
        }
    }
    let (p, t) = hit?;
    let v: serde_json::Value = match serde_json::from_str(t.trim()) {
        Ok(v) => v,
        Err(_) => {
            let _ = fs::remove_file(&p);
            return None;
        }
    };
    if v.get("id").and_then(|x| x.as_str()) != Some(id) {
        return None;
    }
    let act = v.get("act").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let _ = fs::remove_file(&p);
    Some(act)
}

impl SegWorker {
    /// 通知栏按钮写 lv_dl_cmd，这里轮询执行；页面内的暂停/继续仍走 command。
    fn poll_cmd(&self) {
        let act = match read_cmd(&self.app, &self.id) {
            Some(a) => a,
            None => return,
        };
        let state = self.app.state::<DownloadState>();
        let st: &DownloadState = &*state;
        match act.as_str() {
            "pause" => {
                self.ctl.paused.store(true, Ordering::Relaxed);
                update_item(&self.app, st, &self.id, |it| {
                    it.status = "paused".to_string();
                    it.speed_bps = 0;
                    it.eta_secs = 0;
                });
                refresh_active(&self.app, st);
            }
            "resume" => {
                self.ctl.paused.store(false, Ordering::Relaxed);
                update_item(&self.app, st, &self.id, |it| {
                    it.status = "downloading".to_string();
                    it.error.clear();
                });
                refresh_active(&self.app, st);
            }
            "cancel" => self.ctl.cancel.store(true, Ordering::Relaxed),
            _ => {}
        }
    }

    fn maybe_emit(&self, done: usize, bytes: u64) {
        let now = now_ms();
        let last = self.emit_ms.load(Ordering::Relaxed);
        if now.saturating_sub(last) < 900 {
            return;
        }
        if self
            .emit_ms
            .compare_exchange(last, now, Ordering::Relaxed, Ordering::Relaxed)
            .is_err()
        {
            return;
        }
        let state = self.app.state::<DownloadState>();
        let st: &DownloadState = &*state;
        let pct = (done as f64 / self.n as f64) * 100.0;
        let elapsed = self.started.elapsed().as_secs_f64().max(0.3);
        let session = bytes.saturating_sub(self.base_bytes);
        let speed = (session as f64 / elapsed) as u64;
        let eta = if pct > 0.5 {
            (elapsed * (100.0 - pct) / pct) as u64
        } else {
            0
        };
        if let Some(item) = update_item(&self.app, st, &self.id, |it| {
            it.progress = pct;
            it.downloaded = bytes;
            it.seg_done = done as i64;
            it.speed_bps = speed;
            it.eta_secs = eta;
            it.duration = self.total_dur;
            it.status = "downloading".to_string();
        }) {
            write_active_item(&self.app, st, &item, false);
        }
    }

    async fn key_bytes(&self, uri: &str) -> Result<Vec<u8>, String> {
        {
            let m = self.keys.lock().unwrap();
            if let Some(v) = m.get(uri) {
                return Ok(v.clone());
            }
        }
        let v = fetch_bytes(&self.client, uri, &self.referer, 20).await?;
        if v.len() != 16 {
            return Err("AES 密钥不是 16 字节".to_string());
        }
        self.keys.lock().unwrap().insert(uri.to_string(), v.clone());
        Ok(v)
    }

    async fn run(self) -> Result<(), String> {
        loop {
            if self.ctl.cancel.load(Ordering::Relaxed) || self.stop.load(Ordering::Relaxed) {
                return Ok(());
            }
            if self.ctl.paused.load(Ordering::Relaxed) {
                self.poll_cmd();
                tokio::time::sleep(Duration::from_millis(250)).await;
                continue;
            }
            self.poll_cmd();
            let i = self.next.fetch_add(1, Ordering::Relaxed);
            if i >= self.n {
                return Ok(());
            }
            let part = self.dir.join(format!("{i:05}.part"));
            if part.exists() {
                continue;
            }
            let seg = &self.segs[i];
            let mut data = fetch_bytes(&self.client, &seg.url, &self.referer, 60).await?;
            if let Some(key) = &seg.key {
                let k = self.key_bytes(&key.uri).await?;
                let iv = key.iv.unwrap_or_else(|| parse_iv_default(seg.seq));
                data = decrypt_segment(&k, iv, &data)?;
            }
            if self.ctl.cancel.load(Ordering::Relaxed) {
                return Ok(());
            }
            let tmp = self.dir.join(format!("{i:05}.tmp"));
            fs::write(&tmp, &data).map_err(|e| format!("写分片失败：{e}"))?;
            fs::rename(&tmp, &part).map_err(|e| format!("分片落盘失败：{e}"))?;
            let d = self.done.fetch_add(1, Ordering::Relaxed) + 1;
            let b = self.bytes.fetch_add(data.len() as u64, Ordering::Relaxed) + data.len() as u64;
            self.maybe_emit(d, b);
        }
    }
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
            let chosen = pick_variant(variants, &settings.quality);
            let best_url = chosen.url.clone();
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

    let (mp4_path, _base_name) = {
        let base = if multi {
            format!("{}-{}", title, label)
        } else {
            title.clone()
        };
        (unique_path(show_dir.join(format!("{base}.mp4"))), base)
    };

    if direct {
        set_status(app, state, id, "downloading");
        update_item(app, state, id, |it| {
            it.path = mp4_path.to_string_lossy().to_string();
            it.dir = show_dir.to_string_lossy().to_string();
            it.url = url.clone();
            it.quality = settings.quality.clone();
        });
        let part = mp4_path.with_extension("mp4.part");
        let mut f = fs::File::create(&part).map_err(|e| RunError::Failed(format!("建文件失败：{e}")))?;
        let resp = client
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
        let mut resp = resp;
        let mut last = Instant::now();
        let started = Instant::now();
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
                let elapsed = started.elapsed().as_secs_f64().max(0.3);
                let speed = (got as f64 / elapsed) as u64;
                let eta = if speed > 0 && total > got {
                    ((total - got) as f64 / speed as f64) as u64
                } else {
                    0
                };
                if let Some(item) = update_item(app, state, id, |it| {
                    it.downloaded = got;
                    it.total_bytes = total;
                    it.progress = pct;
                    it.speed_bps = speed;
                    it.eta_secs = eta;
                    it.status = "downloading".to_string();
                }) {
                    write_active_item(app, state, &item, false);
                }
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
    if n == 0 {
        return Err(RunError::Failed("这个播放列表没有分片".to_string()));
    }
    set_status(app, state, id, "downloading");
    update_item(app, state, id, |it| {
        it.duration = total_dur;
        it.path = mp4_path.to_string_lossy().to_string();
        it.dir = show_dir.to_string_lossy().to_string();
        it.seg_total = n as i64;
        it.url = url.clone();
        it.quality = settings.quality.clone();
    });

    let dir = part_dir(app, id);
    fs::create_dir_all(&dir).map_err(|e| RunError::Failed(format!("建临时目录失败：{e}")))?;
    let (done0, bytes0) = count_parts(app, id);
    let done0 = done0.min(n);
    if done0 > 0 {
        let pct = (done0 as f64 / n as f64) * 100.0;
        if let Some(item) = update_item(app, state, id, |it| {
            it.progress = pct;
            it.downloaded = bytes0;
            it.seg_done = done0 as i64;
        }) {
            write_active_item(app, state, &item, false);
        }
    }

    let segs = Arc::new(media.segments);
    let next = Arc::new(AtomicUsize::new(0));
    let done = Arc::new(AtomicUsize::new(done0));
    let bytes = Arc::new(AtomicU64::new(bytes0));
    let emit_ms = Arc::new(AtomicU64::new(0));
    let stop = Arc::new(AtomicBool::new(false));
    let keys: Arc<Mutex<HashMap<String, Vec<u8>>>> = Arc::new(Mutex::new(HashMap::new()));
    let referer = origin_of(&url);

    let mut set = tokio::task::JoinSet::new();
    for _ in 0..SEG_WORKERS {
        let w = SegWorker {
            app: app.clone(),
            id: id.to_string(),
            client: client.clone(),
            segs: segs.clone(),
            dir: dir.clone(),
            referer: referer.clone(),
            keys: keys.clone(),
            ctl: ctl.clone(),
            next: next.clone(),
            done: done.clone(),
            bytes: bytes.clone(),
            base_bytes: bytes0,
            started: Instant::now(),
            emit_ms: emit_ms.clone(),
            stop: stop.clone(),
            n,
            total_dur,
        };
        set.spawn(async move { w.run().await });
    }

    let mut first_err: Option<String> = None;
    while let Some(res) = set.join_next().await {
        match res {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                if first_err.is_none() {
                    first_err = Some(e);
                }
                stop.store(true, Ordering::Relaxed);
            }
            Err(e) => {
                if first_err.is_none() {
                    first_err = Some(format!("下载线程异常：{e}"));
                }
                stop.store(true, Ordering::Relaxed);
            }
        }
    }

    if ctl.cancel.load(Ordering::Relaxed) {
        return Err(RunError::Canceled);
    }
    if let Some(e) = first_err {
        return Err(RunError::Failed(e));
    }
    let (donef, _) = count_parts(app, id);
    if donef < n {
        return Err(RunError::Failed(format!(
            "还有 {} 个分片没下完，点继续重试",
            n - donef
        )));
    }

    // 按顺序拼成一个 TS，交给 Android 壳转封装
    let ts_path = cache_dir(app).join("dl_tmp").join(format!("{id}.ts"));
    {
        let out = fs::File::create(&ts_path)
            .map_err(|e| RunError::Failed(format!("建临时文件失败：{e}")))?;
        let mut out = std::io::BufWriter::new(out);
        for i in 0..n {
            if ctl.cancel.load(Ordering::Relaxed) {
                let _ = fs::remove_file(&ts_path);
                return Err(RunError::Canceled);
            }
            let p = dir.join(format!("{i:05}.part"));
            let mut f = fs::File::open(&p)
                .map_err(|e| RunError::Failed(format!("分片 {i} 不见了：{e}")))?;
            std::io::copy(&mut f, &mut out)
                .map_err(|e| RunError::Failed(format!("拼接分片失败：{e}")))?;
        }
        out.flush()
            .map_err(|e| RunError::Failed(format!("写临时文件失败：{e}")))?;
    }
    let _ = fs::remove_dir_all(&dir);
    update_item(app, state, id, |it| {
        it.progress = 100.0;
        it.speed_bps = 0;
        it.eta_secs = 0;
        it.seg_done = n as i64;
    });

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
