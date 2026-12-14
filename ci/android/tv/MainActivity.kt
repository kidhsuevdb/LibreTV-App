package com.libretv.tv

import android.content.Context
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import java.io.File

/**
 * LibreTV 双端宿主：
 *  - 手机（默认）：页面通过 Rust 的 set_ui_mode 写标记文件，这里轮询切换方向 / 系统栏。
 *  - 电视（Leanback / 无触摸屏 / UI_MODE_TYPE_TELEVISION）：锁定横屏 + 沉浸式，方向键与 OK/BACK
 *    全部转交给网页里的 tv_nav.js 做焦点导航；网页返回 "ime" 就弹输入法，"exit" 就退出应用。
 * 所有窗口操作都延后到 decorView attach 之后；任何一步失败都不影响页面本身。
 */
class MainActivity : TauriActivity() {
    private val handler = Handler(Looper.getMainLooper())
    private var tvMode = false
    private var webView: WebView? = null
    private var started = false
    private var tvBridgeAdded = false

    // 手机端状态
    private var lastMode: String = ""

    // 电视端状态：连续 BACK 且网页无响应时兜底退出，避免卡死
    private var imeOpen = false
    private var backStrikes = 0
    private var lastBackAt = 0L
    private var backHold: Runnable? = null

    /* ---------------- 电视虚拟光标：JS -> 原生触摸注入 ---------------- */
    private inner class TvBridge {
        @JavascriptInterface
        fun tap(cssX: Float, cssY: Float) {
            val wv = webView ?: return
            wv.post { dispatchTap(wv, cssX, cssY) }
        }

        @JavascriptInterface
        fun swipe(cssX1: Float, cssY1: Float, cssX2: Float, cssY2: Float, ms: Int) {
            val wv = webView ?: return
            wv.post { dispatchSwipe(wv, cssX1, cssY1, cssX2, cssY2, ms) }
        }
    }

    private fun ensureBridge(wv: WebView) {
        if (tvBridgeAdded) return
        try {
            wv.addJavascriptInterface(TvBridge(), "LVNative")
            tvBridgeAdded = true
            Log.i("LibreTV", "LVNative bridge ready")
        } catch (t: Throwable) {
            Log.w("LibreTV", "LVNative bridge failed: $t")
        }
    }

    private fun densityOf(wv: WebView): Float = try {
        wv.resources.displayMetrics.density
    } catch (t: Throwable) {
        1f
    }

    private fun dispatchTap(wv: WebView, cssX: Float, cssY: Float) {
        try {
            val d = densityOf(wv)
            val x = cssX * d
            val y = cssY * d
            try { wv.requestFocus() } catch (_: Throwable) {}
            val t = SystemClock.uptimeMillis()
            val down = MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, x, y, 0)
            wv.dispatchTouchEvent(down)
            down.recycle()
            val up = MotionEvent.obtain(t, t + 42, MotionEvent.ACTION_UP, x, y, 0)
            wv.dispatchTouchEvent(up)
            up.recycle()
        } catch (t: Throwable) {
            Log.w("LibreTV", "tap failed: $t")
        }
    }

    private fun dispatchSwipe(wv: WebView, cssX1: Float, cssY1: Float, cssX2: Float, cssY2: Float, ms: Int) {
        try {
            val d = densityOf(wv)
            val x1 = cssX1 * d
            val y1 = cssY1 * d
            val x2 = cssX2 * d
            val y2 = cssY2 * d
            val dur = if (ms < 120) 120 else if (ms > 900) 900 else ms
            try { wv.requestFocus() } catch (_: Throwable) {}
            val t0 = SystemClock.uptimeMillis()
            var e = MotionEvent.obtain(t0, t0, MotionEvent.ACTION_DOWN, x1, y1, 0)
            wv.dispatchTouchEvent(e)
            e.recycle()
            val steps = 8
            for (i in 1..steps) {
                val tt = t0 + dur.toLong() * i / steps
                val x = x1 + (x2 - x1) * i / steps
                val y = y1 + (y2 - y1) * i / steps
                e = MotionEvent.obtain(t0, tt, MotionEvent.ACTION_MOVE, x, y, 0)
                wv.dispatchTouchEvent(e)
                e.recycle()
            }
            e = MotionEvent.obtain(t0, t0 + dur.toLong(), MotionEvent.ACTION_UP, x2, y2, 0)
            wv.dispatchTouchEvent(e)
            e.recycle()
        } catch (t: Throwable) {
            Log.w("LibreTV", "swipe failed: $t")
        }
    }

    private val poll = object : Runnable {
        override fun run() {
            try {
                checkMode()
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
        super.onCreate(savedInstanceState)
        tvMode = detectTv()
        if (tvMode) {
            enterTvShell()
        } else {
            enterPhoneShell()
        }
    }

    /* ---------------- 电视 ---------------- */

    private fun detectTv(): Boolean {
        try {
            val ui = resources.configuration.uiMode and Configuration.UI_MODE_TYPE_MASK
            if (ui == Configuration.UI_MODE_TYPE_TELEVISION) return true
            val pm = packageManager
            if (pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK)) return true
            if (pm.hasSystemFeature("android.hardware.type.television")) return true
            if (!pm.hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN)) return true
            // 盒子 / 电视常见：横屏 + 大屏，但系统没正确上报 television
            val cfg = resources.configuration
            if (cfg.orientation == Configuration.ORIENTATION_LANDSCAPE && cfg.smallestScreenWidthDp >= 600) return true
        } catch (_: Throwable) {
        }
        return false
    }

    private fun enterTvShell() {
        try {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            window.setBackgroundDrawable(ColorDrawable(Color.BLACK))
        } catch (_: Throwable) {
        }
        window.decorView.post {
            started = true
            safeTvApply()
            handler.postDelayed({ scheduleBoot(0) }, 400)
        }
    }

    private fun safeTvApply() {
        try {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            hideSystemBars(window)
        } catch (e: Throwable) {
            Log.e("LVTV", "apply failed: " + e.message)
        }
    }

    /** 找到 Tauri 的 WebView，然后周期性写入 TV 标记，页面里轮询这个标记自行启用遥控导航。 */
    private fun scheduleBoot(attempt: Int) {
        if (!tvMode) return
        try {
            if (webView == null) webView = findWebView(window.decorView)
            webView?.let { ensureBridge(it) }
            webView?.evaluateJavascript(
                "(function(){try{window.__TV_MODE=true;if(window.__tvBoot)window.__tvBoot();return 1;}catch(e){return 0;}})()",
                null
            )
        } catch (_: Throwable) {
        }
        // 前 2 分钟反复注入（覆盖首页加载 / 跳播放页），之后由按键时注入兜底
        if (attempt < 150) handler.postDelayed({ scheduleBoot(attempt + 1) }, 800)
    }

    private fun findWebView(v: View?): WebView? {
        if (v == null) return null
        if (v is WebView) return v
        if (v is ViewGroup) {
            for (i in 0 until v.childCount) {
                val found = findWebView(v.getChildAt(i))
                if (found != null) return found
            }
        }
        return null
    }

    /**
     * 输入法是否真的展开。不能用 InputMethodManager.isAcceptingText：输入框一旦拿到焦点它就一直为 true，
     * 结果键盘收起后方向键还被全部丢给输入法，遥控器就“卡”在输入框里出不来。
     * Android 10 用 systemWindowInsetBottom，Android 11+ 用 WindowInsets.Type.ime()。
     */
    private fun imeVisible(): Boolean {
        return try {
            val insets = window.decorView.rootWindowInsets
            if (insets == null) {
                imeOpen
            } else if (Build.VERSION.SDK_INT >= 30) {
                insets.isVisible(WindowInsets.Type.ime())
            } else {
                insets.systemWindowInsetBottom > 0
            }
        } catch (_: Throwable) {
            imeOpen
        }
    }

    private fun showIme() {
        try {
            val wv = webView ?: return
            imeOpen = true
            wv.isFocusable = true
            wv.isFocusableInTouchMode = true
            wv.requestFocus()
            val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
            imm.showSoftInput(wv, InputMethodManager.SHOW_FORCED)
            // 电视上的输入法唤醒偶尔会慢半拍，300ms 没起来再补一次
            handler.postDelayed({
                try {
                    if (!imeVisible() && webView != null) {
                        imm.showSoftInput(webView, InputMethodManager.SHOW_FORCED)
                    }
                } catch (_: Throwable) {
                }
            }, 400)
        } catch (_: Throwable) {
        }
    }

    private fun tvKeyName(code: Int): String? {
        return when (code) {
            KeyEvent.KEYCODE_DPAD_UP -> "UP"
            KeyEvent.KEYCODE_DPAD_DOWN -> "DOWN"
            KeyEvent.KEYCODE_DPAD_LEFT -> "LEFT"
            KeyEvent.KEYCODE_DPAD_RIGHT -> "RIGHT"
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> "OK"
            KeyEvent.KEYCODE_BACK -> "BACK"
            else -> null
        }
    }

    /** 当前 WebView 是否还在 LibreTV 自己的页面（Tauri 本地资源） */
    private fun isLocalPage(url: String?): Boolean {
        if (url == null) return true
        return url.startsWith("http://tauri.localhost") ||
            url.startsWith("https://tauri.localhost") ||
            url.startsWith("file://") ||
            url.startsWith("asset://") ||
            url.startsWith("about:")
    }

    private fun sendKey(name: String) {
        if (webView == null) webView = findWebView(window.decorView)
            webView?.let { ensureBridge(it) }
        val wv = webView ?: return
        val js = "(function(){try{window.__TV_MODE=true;if(window.__tvBoot)window.__tvBoot();" +
            "return (window.__tvKey&&window.__tvKey('" + name + "'))||'';}catch(e){return '';}})()"
        try {
            wv.evaluateJavascript(js) { raw ->
                val r = raw?.trim()?.trim('"') ?: ""
                when (r) {
                    "ime" -> showIme()
                    "exit" -> {
                        try {
                            finish()
                        } catch (_: Throwable) {
                        }
                    }
                    else -> {
                        if (name == "BACK" && r.isEmpty()) {
                            // 网页没接管返回（外链页 / 还在加载）：先让 WebView 自己回退，
                            // 回不去才计数退出，避免一次误跳就把 App 杀掉
                            if (wv.canGoBack()) {
                                backStrikes = 0
                                try {
                                    wv.goBack()
                                } catch (_: Throwable) {
                                }
                            } else {
                                val now = System.currentTimeMillis()
                                if (now - lastBackAt < 4000) backStrikes++ else backStrikes = 1
                                lastBackAt = now
                                if (backStrikes >= 5) {
                                    try {
                                        finish()
                                    } catch (_: Throwable) {
                                    }
                                }
                            }
                        } else if (name == "BACK") {
                            backStrikes = 0
                        }
                    }
                }
            }
        } catch (_: Throwable) {
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (!tvMode) return super.dispatchKeyEvent(event)
        val name = tvKeyName(event.keyCode) ?: return super.dispatchKeyEvent(event)
        // 输入法展开时，方向/OK 交给输入法选字；BACK 只负责收键盘，不交给网页
        if (imeVisible()) {
            if (name == "BACK" && event.action == KeyEvent.ACTION_DOWN) {
                imeOpen = false
            }
            return super.dispatchKeyEvent(event)
        }
        if (webView == null) webView = findWebView(window.decorView)
            webView?.let { ensureBridge(it) }
        val wv = webView
        // 已经离开 LibreTV（跳进了网页）：方向键还给 WebView，BACK 只做网页回退
        if (wv != null && !isLocalPage(wv.url)) {
            if (name == "BACK") {
                if (event.action == KeyEvent.ACTION_DOWN) {
                    if (wv.canGoBack()) {
                        try {
                            wv.goBack()
                        } catch (_: Throwable) {
                        }
                    } else {
                        try {
                            finish()
                        } catch (_: Throwable) {
                        }
                    }
                }
                return true
            }
            return super.dispatchKeyEvent(event)
        }
        if (event.action == KeyEvent.ACTION_UP) {
            if (name == "BACK") {
                backHold?.let { handler.removeCallbacks(it) }
                backHold = null
            }
            return true
        }
        if (event.action != KeyEvent.ACTION_DOWN) return true
        if (event.repeatCount > 0 && (name == "OK" || name == "BACK")) return true
        // 长按返回 2 秒 = 直接退出（最后的逃生口）
        if (name == "BACK") {
            backHold?.let { handler.removeCallbacks(it) }
            val hold = Runnable {
                backHold = null
                try {
                    finish()
                } catch (_: Throwable) {
                }
            }
            backHold = hold
            handler.postDelayed(hold, 2000)
        }
        sendKey(name)
        return true
    }

    /* ---------------- 手机（保持原行为） ---------------- */

    private fun enterPhoneShell() {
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
        if (tvMode) {
            try {
                safeTvApply()
            } catch (_: Throwable) {
            }
            return
        }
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
        backHold?.let { handler.removeCallbacks(it) }
        backHold = null
        super.onDestroy()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (tvMode) {
            if (hasFocus) safeTvApply()
            return
        }
        if (hasFocus && started && lastMode == "fullscreen") {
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
        val want = if (isFullscreenMode(mode)) {
            ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        } else {
            ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        }
        if (mode == lastMode && requestedOrientation == want) return
        lastMode = mode
        safeApply(mode)
    }

    /** 电视永远是 16:9 横屏：播放页发来的 fullscreen_portrait 也按横屏处理。 */
    private fun isFullscreenMode(mode: String): Boolean = mode.startsWith("fullscreen")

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
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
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
