package com.libretv.common

import android.app.Activity
import android.app.PendingIntent
import android.content.ClipData
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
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
 * 应用内升级的「安装」半边：校验 sha256 + 包名/版本/签名 → 系统 PackageInstaller 会话 →
 * MediaStore 公共 Download → FileProvider，逐级回退。
 *
 * 为什么加 PackageInstaller：一加/ColorOS 的安装器对 content:// URI 很挑，
 * 读不到就报「安装包已损坏」。会话方式由系统自己读流，绕开 URI 授权这一层。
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
    private const val MIME = "application/vnd.android.package-archive"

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
                    /* 装之前先把「这到底是不是本应用的升级包」查清楚：
                       包名、versionCode、签名三项任一不对，就直接给明确原因，
                       不再把问题丢给 ROM 的安装器去报「安装包已损坏」。 */
                    val bad = precheck(activity, apk)
                    if (bad != null) {
                        result(activity, "error", "安装包校验未通过：$bad")
                        return@Thread
                    }
                    val canInstall = Build.VERSION.SDK_INT < 26 || activity.packageManager.canRequestPackageInstalls()
                    if (!canInstall) {
                        activity.runOnUiThread { askPermission(activity) }
                        return@Thread
                    }
                    // 1) 系统会话：系统自己读流，绕开 content URI 授权
                    if (tryPackageInstaller(activity, apk)) {
                        result(activity, "installing", "已交给系统安装器")
                        return@Thread
                    }
                    // 2) 公共 Download（MediaStore）+ 系统安装器
                    val media = copyToDownloads(activity, apk)
                    activity.runOnUiThread { launchView(activity, apk, media) }
                } catch (e: Throwable) {
                    result(activity, "error", "安装准备失败：" + e.message)
                }
            }.start()
        } catch (e: Throwable) {
            Log.e(TAG, "tick failed: " + e.message)
        }
    }

    /**
     * 返回 null 表示通过；否则返回给用户看的原因。
     * 只做「是不是本应用的新版本、签名一致」这三件事，不猜别的。
     */
    private fun precheck(activity: Activity, apk: File): String? {
        return try {
            val pm = activity.packageManager
            val flags = sigFlags()
            val ai = pm.getPackageArchiveInfo(apk.absolutePath, flags)
                ?: return "安装包解析失败（文件可能不完整）"
            try {
                val appInfo = ai.applicationInfo
                if (appInfo != null) {
                    appInfo.sourceDir = apk.absolutePath
                    appInfo.publicSourceDir = apk.absolutePath
                }
            } catch (_: Throwable) {
            }
            if (ai.packageName != activity.packageName) return "包名不匹配：" + ai.packageName
            val newVc = versionCodeOf(ai)
            val cur = pm.getPackageInfo(activity.packageName, flags)
            val curVc = versionCodeOf(cur)
            if (newVc <= curVc) return "版本没有变新：$newVc ≤ $curVc"
            val apkSigners = signerHashes(ai)
            val curSigners = signerHashes(cur)
            /* 读不到签名不拦：sha256 已校验，签名不一致系统也会拒绝覆盖安装。
               读得到就一定要一致。 */
            if (apkSigners.isNotEmpty() && curSigners.isNotEmpty() &&
                apkSigners.intersect(curSigners).isEmpty()) return "签名与当前应用不一致"
            null
        } catch (e: Throwable) {
            "校验时出错：" + e.message
        }
    }

    @Suppress("DEPRECATION")
    private fun sigFlags(): Int =
        if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES

    @Suppress("DEPRECATION")
    private fun versionCodeOf(pi: android.content.pm.PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= 28) pi.longVersionCode else pi.versionCode.toLong()

    private fun signerHashes(pi: android.content.pm.PackageInfo): Set<String> {
        val out = HashSet<String>()
        try {
            if (Build.VERSION.SDK_INT >= 28) {
                val si = pi.signingInfo ?: return out
                for (s in si.apkContentsSigners) out.add(sha256(s.toByteArray()))
            } else {
                val sigs: Array<android.content.pm.Signature> = pi.signatures ?: emptyArray()
                for (s in sigs) out.add(sha256(s.toByteArray()))
            }
        } catch (_: Throwable) {
        }
        return out
    }

    private fun sha256(bytes: ByteArray): String {
        val md = MessageDigest.getInstance("SHA-256")
        md.update(bytes)
        val sb = StringBuilder()
        for (b in md.digest()) sb.append(String.format("%02x", b))
        return sb.toString()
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

    /** 系统 PackageInstaller 会话；失败返回 false，交给 MediaStore 回退。 */
    private fun tryPackageInstaller(activity: Activity, apk: File): Boolean {
        return try {
            val installer = activity.packageManager.packageInstaller
            val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
            params.setAppPackageName(activity.packageName)
            val id = installer.createSession(params)
            val session = installer.openSession(id)
            try {
                session.openWrite("base.apk", 0, apk.length()).use { out ->
                    apk.inputStream().use { input -> input.copyTo(out) }
                    session.fsync(out)
                }
                val cb = Intent(activity, ApkInstallReceiver::class.java)
                cb.putExtra("lv_session", id)
                var f = PendingIntent.FLAG_UPDATE_CURRENT
                if (Build.VERSION.SDK_INT >= 31) f = f or PendingIntent.FLAG_MUTABLE
                val pending = PendingIntent.getBroadcast(activity, id, cb, f)
                session.commit(pending.intentSender)
            } finally {
                try {
                    session.close()
                } catch (_: Throwable) {
                }
            }
            true
        } catch (e: Throwable) {
            Log.w(TAG, "PackageInstaller failed: " + e.message)
            false
        }
    }

    /** 把安装包复制到公共 Download/LibreTV，返回 MediaStore URI；失败返回 null。 */
    private fun copyToDownloads(activity: Activity, apk: File): Uri? {
        if (Build.VERSION.SDK_INT < 29) return null
        return try {
            val resolver = activity.contentResolver
            val values = ContentValues()
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, apk.name)
            values.put(MediaStore.MediaColumns.MIME_TYPE, MIME)
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/LibreTV")
            values.put(MediaStore.MediaColumns.IS_PENDING, 1)
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return null
            resolver.openOutputStream(uri)?.use { out ->
                apk.inputStream().use { input -> input.copyTo(out) }
            } ?: return null
            val done = ContentValues()
            done.put(MediaStore.MediaColumns.IS_PENDING, 0)
            resolver.update(uri, done, null, null)
            uri
        } catch (e: Throwable) {
            Log.w(TAG, "copyToDownloads failed: " + e.message)
            null
        }
    }

    private fun askPermission(activity: Activity) {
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
    }

    private fun launchView(activity: Activity, apk: File, media: Uri?) {
        val uri = media ?: try {
            FileProvider.getUriForFile(activity, activity.packageName + ".lvupdate", apk)
        } catch (_: Throwable) {
            null
        }
        if (uri == null) {
            result(activity, "error", "安装包已复制到 Download/LibreTV，请到文件管理里手动安装")
            return
        }
        var launched = false
        try {
            val i = Intent(Intent.ACTION_VIEW)
            i.setDataAndType(uri, MIME)
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            // 个别 ROM 只在 ClipData 里看到 URI 才给安装器授权
            try {
                i.clipData = ClipData.newRawUri("apk", uri)
            } catch (_: Throwable) {
            }
            activity.startActivity(i)
            launched = true
        } catch (e: Throwable) {
            Log.w(TAG, "ACTION_VIEW failed: " + e.message)
        }
        if (!launched) {
            try {
                val j = Intent(Intent.ACTION_INSTALL_PACKAGE)
                j.setDataAndType(uri, MIME)
                j.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                j.putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true)
                activity.startActivity(j)
                launched = true
            } catch (e: Throwable) {
                Log.w(TAG, "ACTION_INSTALL_PACKAGE failed: " + e.message)
            }
        }
        if (launched) {
            result(activity, "installing", "")
        } else {
            result(activity, "error", "拉起安装器失败；安装包在 Download/LibreTV，可到文件管理里手动安装")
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
