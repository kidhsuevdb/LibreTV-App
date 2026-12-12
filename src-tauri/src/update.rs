/* ============================================================
 * 应用内更新（4.0.3）
 *
 * 分工：
 *   Rust  负责「下载 APK + 写进度文件」（reqwest 流式，不占 WebView 内存）
 *   Kotlin 负责「校验 sha256 + 拉起系统安装器」（FileProvider + PackageInstaller）
 *   两边都用 filesDir 下的 JSON 文件通信，和 ui_mode / 下载标记是同一套思路，
 *   不碰 JNI、不注册 Tauri 插件，任何一步失败都只写状态、不崩页面。
 *
 * 文件：
 *   lv_update_state.json   Rust 写：{phase:downloading|done|error, got, total, path, msg}
 *   lv_update_install.json Rust 写：{path, sha256}   ← Kotlin 读到就干活并删除
 *   lv_update_result.json  Kotlin 写：{phase:installing|need_permission|error, msg}
 * ============================================================ */
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use tauri::AppHandle;

static BUSY: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);

pub fn home(app: &AppHandle) -> PathBuf {
    crate::download::android_home(app)
}

fn write_atomic(path: &PathBuf, text: &str) {
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let tmp = path.with_extension("tmp");
    if fs::File::create(&tmp)
        .and_then(|mut f| f.write_all(text.as_bytes()))
        .is_ok()
    {
        let _ = fs::rename(&tmp, path);
    }
}

fn sanitize(name: &str) -> String {
    let mut s = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
            s.push(c);
        }
    }
    if s.is_empty() || !s.to_lowercase().ends_with(".apk") {
        s = "LibreTV-update.apk".to_string();
    }
    s
}

fn write_state(app: &AppHandle, phase: &str, got: u64, total: u64, path: &str, msg: &str) {
    let j = serde_json::json!({
        "phase": phase,
        "got": got,
        "total": total,
        "path": path,
        "msg": msg,
        "at": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    });
    write_atomic(&home(app).join("lv_update_state.json"), &j.to_string());
}

fn read_text(p: PathBuf) -> String {
    fs::read_to_string(p).unwrap_or_default()
}

/// 页面轮询这一个口：下载进度 + Kotlin 的安装结果一次取回
#[tauri::command]
pub fn update_state(app: AppHandle) -> String {
    let h = home(&app);
    let dl = read_text(h.join("lv_update_state.json"));
    let ins = read_text(h.join("lv_update_result.json"));
    serde_json::json!({
        "download": if dl.trim().is_empty() { serde_json::Value::Null } else { serde_json::from_str(&dl).unwrap_or(serde_json::Value::Null) },
        "install": if ins.trim().is_empty() { serde_json::Value::Null } else { serde_json::from_str(&ins).unwrap_or(serde_json::Value::Null) }
    })
    .to_string()
}

#[tauri::command]
pub fn update_cancel(app: AppHandle) -> bool {
    CANCEL.store(true, Ordering::SeqCst);
    let h = home(&app);
    let _ = fs::remove_file(h.join("lv_update_state.json"));
    true
}

#[tauri::command]
pub fn update_clear(app: AppHandle) -> bool {
    let h = home(&app);
    for n in ["lv_update_state.json", "lv_update_install.json", "lv_update_result.json"] {
        let _ = fs::remove_file(h.join(n));
    }
    true
}

/// 只把「请求安装」写进文件，真正装由 Kotlin 做（WebView 没有权限拉起安装器）
#[tauri::command]
pub fn update_install(app: AppHandle, path: String, sha256: String) -> Result<bool, String> {
    let f = PathBuf::from(&path);
    if !f.exists() {
        return Err("安装包不存在".to_string());
    }
    let _ = fs::remove_file(home(&app).join("lv_update_result.json"));
    let j = serde_json::json!({ "path": path, "sha256": sha256 });
    write_atomic(&home(&app).join("lv_update_install.json"), &j.to_string());
    Ok(true)
}

#[tauri::command]
pub async fn update_download(app: AppHandle, url: String, name: String) -> Result<String, String> {
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("已有下载在进行".to_string());
    }
    CANCEL.store(false, Ordering::SeqCst);
    let dir = home(&app).join("lvupdate");
    let _ = fs::create_dir_all(&dir);
    let dest = dir.join(sanitize(&name));
    let dest_s = dest.to_string_lossy().to_string();

    write_state(&app, "downloading", 0, 0, &dest_s, "");
    let result = download_to(&app, &url, &dest).await;
    BUSY.store(false, Ordering::SeqCst);

    match result {
        Ok(size) => {
            write_state(&app, "done", size, size, &dest_s, "");
            Ok(dest_s)
        }
        Err(e) => {
            let phase = if CANCEL.load(Ordering::SeqCst) { "cancel" } else { "error" };
            write_state(&app, phase, 0, 0, &dest_s, &e);
            Err(e)
        }
    }
}

async fn download_to(app: &AppHandle, url: &str, dest: &PathBuf) -> Result<u64, String> {
    let client = reqwest::Client::builder()
        /* 4.0.3 这里写的是 30 秒总超时：40MB 的包在 1MB/s 的镜像上必然超时。
           4.0.4 改成「长总超时 + 分块停滞检测」：慢但一直有进度就继续下。 */
        .timeout(Duration::from_secs(1800))
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("client: {}", e))?;
    let mut resp = client
        .get(url)
        .header(reqwest::header::USER_AGENT, "LibreTV-TauriApp/4.0")
        .send()
        .await
        .map_err(|e| format!("connect: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let total = resp.content_length().unwrap_or(0);

    let tmp = dest.with_extension("part");
    let mut f = fs::File::create(&tmp).map_err(|e| format!("create: {}", e))?;
    let mut got: u64 = 0;
    let mut last = Instant::now();

    loop {
        let next = tokio::time::timeout(Duration::from_secs(90), resp.chunk()).await;
        let chunk = match next {
            Ok(Ok(Some(c))) => c,
            Ok(Ok(None)) => break,
            Ok(Err(e)) => return Err(format!("read: {}", e)),
            Err(_) => return Err("下载停滞超过 90 秒".to_string()),
        };
        if CANCEL.load(Ordering::SeqCst) {
            let _ = fs::remove_file(&tmp);
            return Err("已取消".to_string());
        }
        f.write_all(&chunk).map_err(|e| format!("write: {}", e))?;
        got += chunk.len() as u64;
        if last.elapsed() > Duration::from_millis(250) {
            last = Instant::now();
            write_state(app, "downloading", got, total, &dest.to_string_lossy(), "");
        }
    }
    drop(f);
    fs::rename(&tmp, dest).map_err(|e| format!("rename: {}", e))?;
    if total > 0 && got != total {
        return Err(format!("下载不完整 {}/{}", got, total));
    }
    Ok(got)
}
