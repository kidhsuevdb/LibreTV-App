package com.libretv.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import org.json.JSONObject
import java.io.File

/**
 * 通知栏动作（暂停/继续/取消）→ filesDir/lv_dl_cmd，
 * Rust 的下载线程轮询这个文件执行，不依赖 Activity 在前台。
 */
class DlActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
        val ctx = context ?: return
        val act = intent?.getStringExtra("act") ?: return
        val id = intent.getStringExtra("id") ?: return
        try {
            val j = JSONObject()
                .put("id", id)
                .put("act", act)
                .put("at", System.currentTimeMillis())
            File(ctx.filesDir, "lv_dl_cmd").writeText(j.toString())
        } catch (_: Throwable) {
        }
    }
}
