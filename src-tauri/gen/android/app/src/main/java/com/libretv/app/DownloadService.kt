package com.libretv.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import org.json.JSONObject
import java.io.File

/**
 * 下载前台服务：只负责「让进程活着 + 通知栏显示进度」。
 * 真正的下载在 Rust，进度由 Rust 写 filesDir/lv_dl_active。
 *
 * 3.8.0 起通知带两个动作（暂停/继续、取消），动作由 DlActionReceiver 落成
 * filesDir/lv_dl_cmd，Rust 的下载线程轮询执行；通知内容加速度、剩余时间和队列数。
 */
class DownloadService : Service() {
    private var running = false
    private var worker: Thread? = null
    private var wake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(1001, buildNotification(JSONObject().put("title", "准备下载…")))
        if (wake == null) {
            try {
                val pm = getSystemService(POWER_SERVICE) as PowerManager
                wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LibreTV:download")
                wake?.setReferenceCounted(false)
                wake?.acquire(6 * 60 * 60 * 1000L)
            } catch (_: Throwable) {
            }
        }
        if (!running) {
            running = true
            worker = Thread {
                while (running) {
                    try {
                        val f = File(filesDir, "lv_dl_active")
                        if (!f.exists()) {
                            stopSelf()
                            break
                        }
                        val j = JSONObject(f.readText())
                        if (!j.optBoolean("active", false)) {
                            stopSelf()
                            break
                        }
                        val mgr = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
                        mgr.notify(1001, buildNotification(j))
                    } catch (_: Throwable) {
                    }
                    try {
                        Thread.sleep(1000)
                    } catch (_: InterruptedException) {
                        break
                    }
                }
            }.also { it.start() }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        running = false
        worker?.interrupt()
        worker = null
        try {
            wake?.release()
        } catch (_: Throwable) {
        }
        wake = null
        try {
            stopForeground(true)
        } catch (_: Throwable) {
        }
        super.onDestroy()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        try {
            val mgr = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            if (mgr.getNotificationChannel(CHANNEL) == null) {
                val ch = NotificationChannel(CHANNEL, "离线下载", NotificationManager.IMPORTANCE_LOW)
                ch.setShowBadge(false)
                mgr.createNotificationChannel(ch)
            }
        } catch (_: Throwable) {
        }
    }

    private fun fmtSpeed(bps: Long): String {
        if (bps <= 0) return "—"
        val kb = bps / 1024.0
        return if (kb < 1024) String.format("%.0f KB/s", kb) else String.format("%.1f MB/s", kb / 1024.0)
    }

    private fun fmtEta(sec: Int): String {
        if (sec <= 0) return ""
        val m = sec / 60
        val s = sec % 60
        return if (m > 0) "${m}分${s}秒" else "${s}秒"
    }

    private fun action(act: String, id: String): PendingIntent {
        val intent = Intent(this, DlActionReceiver::class.java)
            .setAction("lv_dl_$act")
            .putExtra("act", act)
            .putExtra("id", id)
        var flags = PendingIntent.FLAG_UPDATE_CURRENT
        if (Build.VERSION.SDK_INT >= 23) flags = flags or PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getBroadcast(this, act.hashCode(), intent, flags)
    }

    private fun buildNotification(j: JSONObject): Notification {
        val title = j.optString("title", "正在下载")
        val label = j.optString("label", "")
        val pct = j.optInt("progress", 0).coerceIn(0, 100)
        val paused = j.optBoolean("paused", false)
        val speed = j.optLong("speed", 0)
        val eta = j.optInt("eta", 0)
        val count = j.optInt("count", 1)
        val id = j.optString("id", "")
        val sub = if (label.isNotEmpty()) "$title · $label" else title
        val line = if (paused) {
            "$sub · 已暂停 · $pct%"
        } else {
            val etaText = fmtEta(eta)
            val tail = if (etaText.isNotEmpty()) " · 剩 $etaText" else ""
            "$sub · $pct% · ${fmtSpeed(speed)}$tail"
        }
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val b = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        b.setContentTitle(if (count > 1) "LibreTV 离线下载 · $count 个任务" else "LibreTV 离线下载")
            .setContentText(line)
            .setStyle(Notification.BigTextStyle().bigText(line))
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
        b.setProgress(100, pct, false)
        if (id.isNotEmpty()) {
            if (paused) {
                b.addAction(android.R.drawable.ic_media_play, "继续", action("resume", id))
            } else {
                b.addAction(android.R.drawable.ic_media_pause, "暂停", action("pause", id))
            }
            b.addAction(android.R.drawable.ic_menu_close_clear_cancel, "取消", action("cancel", id))
        }
        return b.build()
    }

    companion object {
        private const val CHANNEL = "lv_download"
    }
}
