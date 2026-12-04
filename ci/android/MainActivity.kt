package com.libretv.app

import android.content.pm.ActivityInfo
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.util.Log
import android.os.Looper
import android.view.View
import android.view.Window
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import java.io.File

/**
 * LibreTV 定制版：页面进/出全屏时，Rust 的 set_ui_mode 会写一个标记文件，
 * 这里定时读取并切换方向 / 系统栏。所有系统调用都做了防护：
 * onCreate 阶段 decorView 还没挂上，调用 insetsController 会 NPE 闪退——必须延后。
 */
class MainActivity : TauriActivity() {
    private val handler = Handler(Looper.getMainLooper())
    private var lastMode: String = "normal"
    private var started = false

    private val poll = object : Runnable {
        override fun run() {
            try {
                checkMode()
            } catch (_: Throwable) {
            }
            handler.postDelayed(this, 300)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // App 启动一律竖屏：把上次残留的全屏状态清掉
        lastMode = "normal"
        writeMode("normal")
        window.decorView.post {
            started = true
            safeApply("normal")
            handler.postDelayed(poll, 500)
        }
    }

    override fun onStop() {
        // 离开 App 时恢复竖屏，避免下次启动还横着
        try { requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED } catch (_: Throwable) {}
        super.onStop()
    }

    private fun writeMode(mode: String) {
        try {
            val base = applicationInfo.dataDir
            for (f in listOf(File("$base/ui_mode"), File("$base/app/ui_mode"), File(filesDir, "ui_mode"))) {
                try {
                    f.parentFile?.mkdirs()
                    f.writeText(mode)
                } catch (_: Throwable) {}
            }
        } catch (_: Throwable) {}
    }

    override fun onDestroy() {
        handler.removeCallbacks(poll)
        super.onDestroy()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        // 有些机型拿回焦点会把系统栏放出来，全屏态下重新收一次
        if (hasFocus && started && lastMode == "fullscreen") {
            safeApply("fullscreen")
        }
    }

    private fun readMode(): String {
        var hit = "";
        val base = try { applicationInfo.dataDir } catch (_: Throwable) { "" }
        val list = ArrayList<File>()
        try { list.add(File(filesDir, "ui_mode")) } catch (_: Throwable) {}
        try { list.add(File(filesDir, "app/ui_mode")) } catch (_: Throwable) {}
        if (base.isNotEmpty()) {
            // Rust 侧 app_data_dir 实际就是 /data/user/0/<pkg>，文件直接落在这里
            list.add(File("$base/ui_mode"))
            list.add(File("$base/app/ui_mode"))
            list.add(File("$base/files/ui_mode"))
            list.add(File("$base/files/app/ui_mode"))
        }
        for (f in list) {
            try {
                if (f.exists()) {
                    val t = f.readText().trim()
                    if (t.isNotEmpty()) { hit = f.absolutePath; Log.d("LVFS", "hit=$hit mode=$t") ; return t }
                }
            } catch (_: Throwable) {
            }
        }
        return "normal"
    }

    private fun checkMode() {
        val mode = readMode()
        if (mode == lastMode) return
        Log.d("LVFS", "mode change -> $mode")
        lastMode = mode
        safeApply(mode)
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
        if (mode == "fullscreen") {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            hideSystemBars(w)
        } else {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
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
