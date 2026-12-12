/* ============================================================
 * 系统媒体音量（4.0.4）
 *
 * 竖滑音量必须调「系统媒体音量」，不能改 video.volume：
 * Android WebView 里 HTMLMediaElement.volume 只是媒体元素增益，
 * 系统混音器的 STREAM_MUSIC 不动，所以气泡在动、声音和音量键都不动。
 *
 * 实现只用 Android 框架类（Activity.getSystemService / AudioManager.*），
 * 不 FindClass 应用类：从 native 线程 FindClass 用的是系统类加载器，
 * 找不到 App 自己的类；框架类没这个问题，也就不需要额外的 Kotlin 文件。
 *
 * 线程：wry 0.51 的 JniHandle::exec 把闭包投到 WebView 所在线程，
 * 闭包拿到 (JNIEnv, Activity, WebView)。命令本身是 async 的，等待时
 * 不占主线程，避免「主线程等主线程」死锁。
 * ============================================================ */
use std::time::Duration;
use tauri::Webview;

#[cfg(target_os = "android")]
use jni::objects::{JObject, JValue};
#[cfg(target_os = "android")]
use jni::JNIEnv;

/// AudioManager.STREAM_MUSIC
#[cfg(target_os = "android")]
const STREAM_MUSIC: i32 = 3;

#[cfg(target_os = "android")]
fn clamp_percent(p: i32) -> i32 {
    if p < 0 {
        0
    } else if p > 100 {
        100
    } else {
        p
    }
}

/// 读系统媒体音量；set_to 有值时先设置再读回，返回真实百分比（按系统档位量化）。
#[cfg(target_os = "android")]
fn audio_percent(env: &mut JNIEnv<'_>, activity: &JObject<'_>, set_to: Option<i32>) -> Result<i32, String> {
    let svc = env
        .new_string("audio")
        .map_err(|e| format!("new_string: {e}"))?;
    let am = env
        .call_method(
            activity,
            "getSystemService",
            "(Ljava/lang/String;)Ljava/lang/Object;",
            &[JValue::Object(&svc)],
        )
        .map_err(|e| format!("getSystemService: {e}"))?
        .l()
        .map_err(|e| format!("no audio service: {e}"))?;
    let max = env
        .call_method(&am, "getStreamMaxVolume", "(I)I", &[JValue::Int(STREAM_MUSIC)])
        .map_err(|e| format!("getStreamMaxVolume: {e}"))?
        .i()
        .map_err(|e| format!("max not int: {e}"))?;
    let max = if max < 1 { 1 } else { max };
    if let Some(p) = set_to {
        let idx = ((clamp_percent(p) as f32) * (max as f32) / 100.0).round() as i32;
        env.call_method(
            &am,
            "setStreamVolume",
            "(III)V",
            &[JValue::Int(STREAM_MUSIC), JValue::Int(idx), JValue::Int(0)],
        )
        .map_err(|e| format!("setStreamVolume: {e}"))?;
    }
    let cur = env
        .call_method(&am, "getStreamVolume", "(I)I", &[JValue::Int(STREAM_MUSIC)])
        .map_err(|e| format!("getStreamVolume: {e}"))?
        .i()
        .map_err(|e| format!("cur not int: {e}"))?;
    Ok(((cur as f32) * 100.0 / (max as f32)).round() as i32)
}

#[cfg(target_os = "android")]
async fn call_android(webview: &Webview, set_to: Option<i32>) -> Result<i32, String> {
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<i32, String>>();
    webview.jni_handle().exec(move |env, activity, _wv| {
        let _ = tx.send(audio_percent(env, activity, set_to));
    });
    match tokio::time::timeout(Duration::from_millis(1500), rx).await {
        Ok(Ok(r)) => r,
        Ok(Err(_)) => Err("音量回调已关闭".to_string()),
        Err(_) => Err("系统音量调用超时".to_string()),
    }
}

/// 读系统媒体音量，返回 0–100。
#[tauri::command]
pub async fn audio_volume_get(webview: Webview) -> Result<i32, String> {
    #[cfg(target_os = "android")]
    {
        call_android(&webview, None).await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = webview;
        Err("系统音量只在 Android 端可用".to_string())
    }
}

/// 把系统媒体音量设到 0–100，返回设置后的真实值。
#[tauri::command]
pub async fn audio_volume_set(webview: Webview, percent: i32) -> Result<i32, String> {
    #[cfg(target_os = "android")]
    {
        call_android(&webview, Some(percent)).await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (webview, percent);
        Err("系统音量只在 Android 端可用".to_string())
    }
}
