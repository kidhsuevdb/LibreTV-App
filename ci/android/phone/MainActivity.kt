package com.libretv.app

import android.Manifest
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.View
import android.view.Window
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import org.json.JSONObject
import java.io.File

/**
 * LibreTV 定制版：页面通过 Rust 的 set_ui_mode 写标记文件，这里轮询读取并切换方向 / 系统栏。
 *
 * 方向规则（唯一状态机）：
 *  - normal              = 竖屏锁定（PORTRAIT）+ 系统栏可见
 *  - fullscreen          = 横屏（SENSOR_LANDSCAPE）+ 沉浸式
 *  - fullscreen_portrait = 竖屏（SENSOR_PORTRAIT）+ 沉浸式
 *
 * 竖屏片（高 > 宽）由播放页判定后写 fullscreen_portrait：只隐藏系统栏、不转屏，
 * 画面靠 CSS 铺满竖屏，避免 9:16 被横屏压成一条窄缝。
 * 冷启动一律回到 normal，不再从文件恢复上一次的全屏状态；
 * 只有播放页真正进入全屏时才写 fullscreen / fullscreen_portrait，离开播放页时由首页重新声明 normal。
 * 所有窗口操作都延后到 decorView attach 之后（onCreate 阶段直接调 insetsController 会 NPE）。
 */
class MainActivity : TauriActivity() {
    private val handler = Handler(Looper.getMainLooper())
    private var lastMode: String = ""
    private var started = false
    private var serviceOn = false
    private var lastPermReq = ""
    private var lastNotifyReq = ""
    private var lastNotifySettings = ""
    private var notifyTick = 0

    private val poll = object : Runnable {
        override fun run() {
            try {
                checkMode()
            } catch (_: Throwable) {
            }
            try {
                pollDownload()
            } catch (_: Throwable) {
            }
            try {
                ApkUpdater.tick(this@MainActivity)
            } catch (_: Throwable) {
            }
            handler.postDelayed(this, 250)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // 先写家目录：Rust 的 init 在 super.onCreate 里就会读它，晚一步就会退回 dataDir
        writeHome()
        super.onCreate(savedInstanceState)
        writeNotifyState()
        // 3.9.3：冷启动先「认领」上次会话残留的请求值。
        // 这三个标记只在「值变了」时才该触发；而 last* 是内存变量，每次启动都是空串，
        // 文件里上次留下的时间戳就会被当成新请求重放一次 —— 通知设置页每次启动自动
        // 弹出的根因就在这里（值是 3.7.0 那次「去开启」写进去的，一直没被清）。
        lastPermReq = readFlag("lv_perm_req")
        lastNotifyReq = readFlag("lv_notify_req")
        lastNotifySettings = readFlag("lv_notify_settings")
        // 冷启动：清掉上次残留的全屏标记，先按竖屏走
        writeMode("normal")
        lastMode = "normal"
        window.decorView.post {
            started = true
            safeApply("normal")
            handler.postDelayed(poll, 300)
        }
    }

    override fun onResume() {
        super.onResume()
        // 回到前台：文件可能被后台的页面改过，强制重读一次
        if (started) {
            lastMode = ""
            try {
                checkMode()
            } catch (_: Throwable) {
            }
        }
    }

    override fun onDestroy() {
        handler.removeCallbacks(poll)
        super.onDestroy()
    }

    /**
     * 把 filesDir 写给 Rust。Rust 的 data_dir 是 /data/user/0/<pkg>（downloads.json 就在那），
     * 它查的是 dataDir/lv_home 与 dataDir/app/lv_home；3.7.0 只写 files/ 下，导致 Rust 回退到
     * dataDir，封装 job / 通知标记全错位。四处都写，谁先读都能读到同一份。
     */
    private fun writeHome() {
        try {
            val home = filesDir.absolutePath
            val data = applicationInfo.dataDir
            val targets = listOf(
                File(filesDir, "lv_home"),
                File(filesDir, "app/lv_home"),
                File(data, "lv_home"),
                File(data, "app/lv_home")
            )
            for (f in targets) {
                try {
                    f.parentFile?.mkdirs()
                    f.writeText(home)
                } catch (_: Throwable) {
                }
            }
        } catch (_: Throwable) {
        }
    }

    /**
     * 下载协调：权限请求、前台服务、通知标记都通过 filesDir 下的文件通信，
     * 和现有 ui_mode 是同一套思路，不碰 JNI / Tauri 插件。
     */
    private fun pollDownload() {
        val req = File(filesDir, "lv_perm_req")
        if (req.exists()) {
            val v = try { req.readText().trim() } catch (_: Throwable) { "" }
            if (v.isNotEmpty() && v != "0" && v != lastPermReq) {
                lastPermReq = v
                askStoragePermission()
                clearFlag("lv_perm_req")
            }
        }

        notifyTick++
        if (notifyTick % 8 == 0) writeNotifyState()

        val nreq = File(filesDir, "lv_notify_req")
        if (nreq.exists()) {
            val v = try { nreq.readText().trim() } catch (_: Throwable) { "" }
            if (v.isNotEmpty() && v != "0" && v != lastNotifyReq) {
                lastNotifyReq = v
                askNotifyPermission()
                clearFlag("lv_notify_req")
            }
        }
        val nset = File(filesDir, "lv_notify_settings")
        if (nset.exists()) {
            val v = try { nset.readText().trim() } catch (_: Throwable) { "" }
            if (v.isNotEmpty() && v != "0" && v != lastNotifySettings) {
                lastNotifySettings = v
                openNotifySettings()
                clearFlag("lv_notify_settings")
            }
        }

        val marker = File(filesDir, "lv_dl_active")
        if (marker.exists()) {
            try {
                val j = JSONObject(marker.readText())
                val active = j.optBoolean("active", false)
                if (active && !serviceOn) {
                    if (startDownloadService()) serviceOn = true
                } else if (!active && serviceOn) {
                    try {
                        stopService(Intent(this, DownloadService::class.java))
                    } catch (_: Throwable) {
                    }
                    serviceOn = false
                }
            } catch (_: Throwable) {
            }
        }

    }

    private fun askStoragePermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            if (Environment.isExternalStorageManager()) return
            try {
                startActivity(
                    Intent(
                        Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                        Uri.parse("package:$packageName")
                    )
                )
            } catch (_: Throwable) {
                try {
                    startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
                } catch (_: Throwable) {
                }
            }
        } else {
            if (checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
                try {
                    requestPermissions(arrayOf(Manifest.permission.WRITE_EXTERNAL_STORAGE), 9001)
                } catch (_: Throwable) {
                }
            }
        }
    }

    /** 读一个标记文件的当前值；不存在就当空串。 */
    private fun readFlag(name: String): String = try {
        val f = File(filesDir, name)
        if (f.exists()) f.readText().trim() else ""
    } catch (_: Throwable) {
        ""
    }

    /** 处理完把标记归零，下次启动不会再当成新请求。 */
    private fun clearFlag(name: String) {
        try {
            File(filesDir, name).writeText("0")
        } catch (_: Throwable) {
        }
    }

    /** 通知开关状态写文件给 Rust / 页面读，权限被拒时下载中心会显示「去开启」。 */
    private fun writeNotifyState() {
        try {
            val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            val on = if (Build.VERSION.SDK_INT >= 24) nm.areNotificationsEnabled() else true
            val f = File(filesDir, "lv_notify_state")
            val v = if (on) "1" else "0"
            if (!f.exists() || f.readText() != v) f.writeText(v)
        } catch (_: Throwable) {
        }
    }

    private fun askNotifyPermission() {
        if (Build.VERSION.SDK_INT < 33) return
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        try {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 9002)
        } catch (_: Throwable) {
        }
    }

    private fun openNotifySettings() {
        try {
            val i = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(i)
        } catch (_: Throwable) {
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == 9002) writeNotifyState()
    }

    private fun startDownloadService(): Boolean {
        return try {
            val i = Intent(this, DownloadService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(i) else startService(i)
            true
        } catch (_: Throwable) {
            false
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        // 拿回焦点只补系统栏，不改方向（方向只由文件决定）
        if (hasFocus && started && isFullscreenMode(lastMode)) {
            try {
                hideSystemBars(window)
            } catch (_: Throwable) {
            }
        }
    }

    private fun writeMode(mode: String) {
        try {
            val base = applicationInfo.dataDir
            val files = listOf(
                File(filesDir, "ui_mode"),
                File(filesDir, "app/ui_mode"),
                File("$base/ui_mode"),
                File("$base/app/ui_mode")
            )
            for (f in files) {
                try {
                    f.parentFile?.mkdirs()
                    f.writeText(mode)
                } catch (_: Throwable) {
                }
            }
        } catch (_: Throwable) {
        }
    }

    /** 取所有候选文件里“最后被写过”的那份，避免旧文件遮蔽新值。 */
    private fun readMode(): String {
        val base = try {
            applicationInfo.dataDir
        } catch (_: Throwable) {
            ""
        }
        val list = ArrayList<File>()
        try {
            list.add(File(filesDir, "ui_mode"))
        } catch (_: Throwable) {
        }
        try {
            list.add(File(filesDir, "app/ui_mode"))
        } catch (_: Throwable) {
        }
        if (base.isNotEmpty()) {
            list.add(File("$base/ui_mode"))
            list.add(File("$base/app/ui_mode"))
            list.add(File("$base/files/ui_mode"))
            list.add(File("$base/files/app/ui_mode"))
        }
        var best: File? = null
        var bestTime = Long.MIN_VALUE
        for (f in list) {
            try {
                if (f.exists() && f.lastModified() > bestTime) {
                    best = f
                    bestTime = f.lastModified()
                }
            } catch (_: Throwable) {
            }
        }
        return try {
            val t = best?.readText()?.trim().orEmpty()
            if (t.isEmpty()) "normal" else t
        } catch (_: Throwable) {
            "normal"
        }
    }

    private fun checkMode() {
        val mode = readMode()
        val want = orientationFor(mode)
        if (mode == lastMode && requestedOrientation == want) return
        lastMode = mode
        safeApply(mode)
    }

    private fun isFullscreenMode(mode: String): Boolean = mode.startsWith("fullscreen")

    /** 全屏的两个方向都算全屏；竖屏全屏只是不转屏，沉浸式完全一样。 */
    private fun orientationFor(mode: String): Int = when (mode) {
        "fullscreen_portrait" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
        "fullscreen_landscape", "fullscreen" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        else -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
    }

    private fun safeApply(mode: String) {
        try {
            applyMode(mode)
            Log.d("LVFS", "applied=$mode attached=" + window.decorView.isAttachedToWindow)
        } catch (e: Throwable) {
            Log.e("LVFS", "apply failed: " + e.message)
        }
    }

    private fun applyMode(mode: String) {
        val w: Window = window
        if (!w.decorView.isAttachedToWindow) return
        if (isFullscreenMode(mode)) {
            requestedOrientation = orientationFor(mode)
            hideSystemBars(w)
        } else {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            showSystemBars(w)
        }
    }

    private fun hideSystemBars(w: Window) {
        w.setFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN, WindowManager.LayoutParams.FLAG_FULLSCREEN)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            w.setDecorFitsSystemWindows(false)
            val c = w.insetsController ?: return
            c.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
            c.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        } else {
            @Suppress("DEPRECATION")
            w.decorView.systemUiVisibility = (
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    or View.SYSTEM_UI_FLAG_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                )
        }
    }

    private fun showSystemBars(w: Window) {
        w.clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            w.setDecorFitsSystemWindows(true)
            val c = w.insetsController ?: return
            c.show(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
        } else {
            @Suppress("DEPRECATION")
            w.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_VISIBLE
        }
    }
}
