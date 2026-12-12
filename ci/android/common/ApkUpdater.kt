package com.libretv.common

import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import android.util.Log
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

/**
 * 应用内升级的「安装」半边：校验 sha256 → 复制到公共 Download（MediaStore）→ 系统安装器。
 * 复制失败才退回 FileProvider（私有目录 URI，部分 ROM 的安装器会判「已损坏」）。
 *
 * 网页/Rust 只往 filesDir 写 lv_update_install.json（path + sha256），
 * 这里在 MainActivity 的轮询里读到就干活；结果写 lv_update_result.json 给页面展示。
 * 不注册 Tauri 插件、不走 JNI：和 ui_mode / 下载标记是同一套文件通信。
 *
 * 注：这个文件是模板，ci/apply-android.mjs 会把 package 改成变体的包名再拷进工程。
 */
object ApkUpdater {
    private const val TAG = "LVUpdater"
    private const val MIN_APK = 1024L * 1024L

    fun tick(activity: Activity) {
        try {
            val req = File(activity.filesDir, "lv_update_install.json")
            if (!req.exists()) return
            val text = try {
                req.readText()
            } catch (e: Throwable) {
                ""
            }
            req.delete()
            if (text.isBlank()) return
            val j = JSONObject(text)
            val path = j.optString("path")
            val sha = j.optString("sha256")
            if (path.isBlank()) {
                result(activity, "error", "缺少安装包路径")
                return
            }
            // 40MB 的包做 sha256 要几百毫秒，别放主线程（会卡住轮询和方向键）
            Thread {
                try {
                    val apk = File(path)
                    if (!apk.exists() || apk.length() < MIN_APK) {
                        result(activity, "error", "安装包不存在或已损坏")
                        return@Thread
                    }
                    if (sha.isNotEmpty() && !sha256(apk).equals(sha, true)) {
                        // 校验不过就不装：宁可让用户手动重下，也不装一个被换过的包
                        try {
                            apk.delete()
                        } catch (_: Throwable) {
                        }
                        result(activity, "error", "安装包校验失败，已删除，请重新下载")
                        return@Thread
                    }
                    /* API 29+ 先复制到公共 Download（MediaStore），再让系统安装器读这个 URI。
                       一加等 ROM 的安装器读不了 App 私有目录的 FileProvider URI，会报「安装包已损坏」。 */
                    val canInstall = Build.VERSION.SDK_INT < 26 || activity.packageManager.canRequestPackageInstalls()
                    val mediaUri = if (canInstall) copyToDownloads(activity, apk) else null
                    activity.runOnUiThread { launch(activity, apk, mediaUri) }
                } catch (e: Throwable) {
                    result(activity, "error", "安装准备失败：" + e.message)
                }
            }.start()
        } catch (e: Throwable) {
            Log.e(TAG, "tick failed: " + e.message)
        }
    }

    private fun sha256(f: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        f.inputStream().use { input ->
            val buf = ByteArray(1 shl 16)
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                md.update(buf, 0, n)
            }
        }
        val sb = StringBuilder()
        for (b in md.digest()) sb.append(String.format("%02x", b))
        return sb.toString()
    }

    /** 把安装包复制到公共 Download/LibreTV，返回 MediaStore URI；失败返回 null。 */
    private fun copyToDownloads(activity: Activity, apk: File): Uri? {
        if (Build.VERSION.SDK_INT < 29) return null
        return try {
            val values = ContentValues()
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, apk.name)
            values.put(MediaStore.MediaColumns.MIME_TYPE, "application/vnd.android.package-archive")
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/LibreTV")
            val resolver = activity.contentResolver
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return null
            resolver.openOutputStream(uri)?.use { out ->
                apk.inputStream().use { input -> input.copyTo(out) }
            } ?: return null
            uri
        } catch (e: Throwable) {
            Log.w(TAG, "copyToDownloads failed: " + e.message)
            null
        }
    }

    private fun launch(activity: Activity, apk: File, mediaUri: Uri?) {
        try {
            if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) {
                // 没有「安装未知应用」权限：先去授权，回来再点安装
                result(activity, "need_permission", "请在设置里允许 LibreTV 安装应用，然后回来再点安装")
                try {
                    val i = Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.packageName)
                    )
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    activity.startActivity(i)
                } catch (_: Throwable) {
                    // 个别电视盒子没有这个设置页：退回到应用详情页
                    try {
                        val i = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + activity.packageName))
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        activity.startActivity(i)
                    } catch (_: Throwable) {
                    }
                }
                return
            }
            val uri = mediaUri
                ?: FileProvider.getUriForFile(activity, activity.packageName + ".lvupdate", apk)
            val i = Intent(Intent.ACTION_VIEW)
            i.setDataAndType(uri, "application/vnd.android.package-archive")
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(i)
            result(activity, "installing", "")
        } catch (e: Throwable) {
            result(activity, "error", "拉起安装器失败：" + e.message)
        }
    }

    private fun result(activity: Activity, phase: String, msg: String) {
        try {
            val j = JSONObject()
            j.put("phase", phase)
            j.put("msg", msg)
            j.put("at", System.currentTimeMillis())
            File(activity.filesDir, "lv_update_result.json").writeText(j.toString())
            Log.i(TAG, "result " + phase + " " + msg)
        } catch (_: Throwable) {
        }
    }
}
