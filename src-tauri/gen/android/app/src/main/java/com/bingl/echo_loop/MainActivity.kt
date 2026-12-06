package com.bingl.echo_loop

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.media.AudioManager
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
  private var safBridge: SafBridge? = null
  private var pendingPickMode = "files"
  /** WebView 引用：返回键、暂停通知都要 evaluateJavascript 过去。 */
  private var appWebView: WebView? = null

  /**
   * 返回键（M-10）由前端决定：Wry 自带的「WebView 历史后退」在 hash 路由下
   * 只会让页面来回跳，这里关掉，改成每次按返回都问一次 JS 的返回栈。
   */
  override val handleBackNavigation: Boolean = false

  /** SAF 选文件 / 选目录共用一个回调，具体用途由 pendingPickMode 决定。 */
  private val pickLauncher =
    registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
      safBridge?.onPicked(pendingPickMode, result.resultCode, result.data)
    }

  /** 拔耳机 / 断开蓝牙时系统会广播 AUDIO_BECOMING_NOISY，收到就暂停。 */
  private val noisyReceiver =
    object : BroadcastReceiver() {
      override fun onReceive(context: Context?, intent: Intent?) {
        if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
          notifyJsPause()
        }
      }
    }
  private var noisyRegistered = false

  override fun onCreate(savedInstanceState: Bundle?) {
    // 启动屏主题负责第一帧，Activity 起来后换成纯色底，两者同色，中间没有白闪
    setTheme(R.style.Theme_echo_loop_Main)
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          dispatchBackToWeb()
        }
      },
    )
  }

  override fun onWebViewCreate(webView: WebView) {
    // WebView 默认白底，先刷成应用深底，等 React 首帧接管
    webView.setBackgroundColor(Color.parseColor("#0E1015"))
    appWebView = webView
    // 屏幕方向由前端按页面切换：播放页允许旋转，其余页面锁竖屏
    webView.addJavascriptInterface(OrientationBridge(), "EchoNative")
    // SAF 导入：选文件 / 选目录后先复制到缓存，再交给 Rust 的导入服务
    val bridge = SafBridge(this, webView) { mode -> openSystemPicker(mode) }
    safBridge = bridge
    webView.addJavascriptInterface(bridge, "EchoSaf")
  }

  override fun onStart() {
    super.onStart()
    registerNoisyReceiver()
  }

  override fun onStop() {
    super.onStop()
    unregisterNoisyReceiver()
  }

  /**
   * 切后台（也包括来电弹全屏通话界面）：先让前端暂停，避免声音在后台继续。
   * 注意要在 super.onPause() 之前发，WebView 被 pause 后 JS 回调可能不再执行。
   */
  override fun onPause() {
    notifyJsPause()
    super.onPause()
  }

  /** 系统选择器：ACTION_OPEN_DOCUMENT（可多选）或 ACTION_OPEN_DOCUMENT_TREE。 */
  fun openSystemPicker(mode: String) {
    pendingPickMode = mode
    val intent =
      if (mode == "folder") {
        Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
      } else {
        Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = "*/*"
          if (mode != "file") putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
      }

    runOnUiThread {
      runCatching { pickLauncher.launch(intent) }
        .onFailure { safBridge?.emitError("无法打开系统文件选择器") }
    }
  }

  // ---------- 返回键与暂停（M-10） ----------

  /** 问一次前端：返回栈里有人处理就吞掉，没有就关掉应用。 */
  private fun dispatchBackToWeb() {
    val view = appWebView
    if (view == null) {
      finishApp()
      return
    }
    view.evaluateJavascript("(window.EchoBack && window.EchoBack()) === true") { result ->
      if (result?.trim() != "true") {
        finishApp()
      }
    }
  }

  private fun finishApp() {
    runOnUiThread {
      if (!isFinishing) {
        finishAndRemoveTask()
      }
    }
  }

  /** 通知前端「现在该暂停了」；页面还没加载完时忽略。 */
  private fun notifyJsPause() {
    val view = appWebView ?: return
    view.post {
      runCatching {
        view.evaluateJavascript("window.EchoPause && window.EchoPause()", null)
      }
    }
  }

  private fun registerNoisyReceiver() {
    if (noisyRegistered) {
      return
    }
    runCatching {
      ContextCompat.registerReceiver(
        this,
        noisyReceiver,
        IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
        ContextCompat.RECEIVER_NOT_EXPORTED,
      )
      noisyRegistered = true
    }
  }

  private fun unregisterNoisyReceiver() {
    if (!noisyRegistered) {
      return
    }
    runCatching { unregisterReceiver(noisyReceiver) }
    noisyRegistered = false
  }

  inner class OrientationBridge {
    @JavascriptInterface
    fun setOrientation(mode: String) {
      val orientation = when (mode) {
        "portrait" -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        "landscape" -> ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
        "locked" -> ActivityInfo.SCREEN_ORIENTATION_LOCKED
        else -> ActivityInfo.SCREEN_ORIENTATION_SENSOR
      }
      runOnUiThread { requestedOrientation = orientation }
    }

    @JavascriptInterface
    fun getOrientation(): String = when (requestedOrientation) {
      ActivityInfo.SCREEN_ORIENTATION_PORTRAIT -> "portrait"
      ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE -> "landscape"
      ActivityInfo.SCREEN_ORIENTATION_LOCKED -> "locked"
      else -> "auto"
    }

    /**
     * 全屏（M-08）：隐藏状态栏与导航条，边缘上划临时唤出。
     * enableEdgeToEdge 已经把内容铺到系统栏下面，这里只切系统栏可见性。
     */
    @JavascriptInterface
    fun setImmersive(on: Boolean) {
      runOnUiThread {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        if (on) {
          controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
          controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
          controller.show(WindowInsetsCompat.Type.systemBars())
        }
      }
    }

    /** 素材库再按一次返回、并确认退出后调用（M-10）。 */
    @JavascriptInterface
    fun exitApp() {
      finishApp()
    }
  }
}