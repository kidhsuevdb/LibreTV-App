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
        startForeground(1001, buildNotification("准备下载…", 0, true))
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
                        val title = j.optString("title", "正在下载")
                        val pct = j.optInt("progress", 0)
                        val mgr = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
                        mgr.notify(1001, buildNotification(title, pct, false))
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

    private fun buildNotification(title: String, pct: Int, indeterminate: Boolean): Notification {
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
        b.setContentTitle("LibreTV 离线下载")
            .setContentText(if (indeterminate) title else "$title · $pct%")
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
        if (indeterminate) b.setProgress(0, 0, true) else b.setProgress(100, pct.coerceIn(0, 100), false)
        return b.build()
    }

    companion object {
        private const val CHANNEL = "lv_download"
    }
}
