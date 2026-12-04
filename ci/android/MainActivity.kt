package com.libretv.app

import android.content.pm.ActivityInfo
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.Window
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import java.io.File

/**
 * LibreTV 定制版：
 * 页面进/出全屏时，Rust 命令 set_ui_mode 会把 "fullscreen"/"normal" 写进应用私有目录，
 * 这里每 250ms 看一次，切换方向并隐藏/恢复系统栏。
 * 用 setRequestedOrientation 的好处：不受系统"自动旋转"开关限制。
 */
class MainActivity : TauriActivity() {
    private val handler = Handler(Looper.getMainLooper())
    private var lastMode: String = ""

    private val poll = object : Runnable {
        override fun run() {
            try {
                checkMode()
            } catch (_: Throwable) {
            }
            handler.postDelayed(this, 250)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        lastMode = readMode()
        applyMode(lastMode)
        handler.postDelayed(poll, 250)
    }

    override fun onDestroy() {
        handler.removeCallbacks(poll)
        super.onDestroy()
    }

    private fun candidates(): List<File> {
        val base = applicationInfo.dataDir
        return listOf(
            File(filesDir, "ui_mode"),
            File(filesDir, "app/ui_mode"),
            File("$base/files/ui_mode"),
            File("$base/files/app/ui_mode"),
            File(cacheDir, "ui_mode")
        )
    }

    private fun readMode(): String {
        for (f in candidates()) {
            try {
                if (f.exists()) {
                    val t = f.readText().trim()
                    if (t.isNotEmpty()) return t
                }
            } catch (_: Throwable) {
            }
        }
        return "normal"
    }

    private fun checkMode() {
        val mode = readMode()
        if (mode == lastMode) return
        lastMode = mode
        applyMode(mode)
    }

    private fun applyMode(mode: String) {
        if (mode == "fullscreen") {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            hideSystemBars()
        } else {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            showSystemBars()
        }
    }

    private fun hideSystemBars() {
        val w: Window = window
        w.setFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN, WindowManager.LayoutParams.FLAG_FULLSCREEN)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            w.setDecorFitsSystemWindows(false)
            w.insetsController?.let {
                it.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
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

    private fun showSystemBars() {
        val w: Window = window
        w.clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            w.setDecorFitsSystemWindows(true)
            w.insetsController?.show(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
        } else {
            @Suppress("DEPRECATION")
            w.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_VISIBLE
        }
    }
}
