package com.libretv.common

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log
import org.json.JSONObject
import java.io.File

/**
 * PackageInstaller 会话的回执：
 * - PENDING_USER_ACTION：把系统安装确认页拉起来（用户点「安装」）
 * - SUCCESS：已完成（应用通常已被替换）
 * - 其它：把失败原因写回 lv_update_result.json，页面能直接显示
 */
class ApkInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        try {
            val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
            when (status) {
                PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                    val confirm = confirmIntent(intent)
                    if (confirm != null) {
                        confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        try {
                            context.startActivity(confirm)
                        } catch (e: Throwable) {
                            write(context, "error", "无法打开安装确认页：" + e.message)
                        }
                    } else {
                        write(context, "error", "系统安装器没有返回确认页")
                    }
                }
                PackageInstaller.STATUS_SUCCESS -> write(context, "done", "")
                else -> {
                    val msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: ""
                    write(context, "error", "系统安装器返回失败：" + msg)
                }
            }
        } catch (e: Throwable) {
            Log.e("LVUpdater", "receiver failed: " + e.message)
        }
    }

    @Suppress("DEPRECATION")
    private fun confirmIntent(intent: Intent): Intent? =
        if (Build.VERSION.SDK_INT >= 33) {
            intent.getParcelableExtra(PackageInstaller.EXTRA_INTENT, Intent::class.java)
        } else {
            intent.getParcelableExtra(PackageInstaller.EXTRA_INTENT)
        }

    private fun write(context: Context, phase: String, msg: String) {
        try {
            val j = JSONObject()
            j.put("phase", phase)
            j.put("msg", msg)
            j.put("at", System.currentTimeMillis())
            File(context.filesDir, "lv_update_result.json").writeText(j.toString())
        } catch (_: Throwable) {
        }
    }
}
