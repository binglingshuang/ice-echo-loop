package com.bingl.echo_loop

import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
  private var safBridge: SafBridge? = null
  private var pendingPickMode = "files"

  /** SAF 选文件 / 选目录共用一个回调，具体用途由 pendingPickMode 决定。 */
  private val pickLauncher =
    registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
      safBridge?.onPicked(pendingPickMode, result.resultCode, result.data)
    }

  override fun onCreate(savedInstanceState: Bundle?) {
    // 启动屏主题负责第一帧，Activity 起来后换成纯色底，两者同色，中间没有白闪
    setTheme(R.style.Theme_echo_loop_Main)
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    // WebView 默认白底，先刷成应用深底，等 React 首帧接管
    webView.setBackgroundColor(Color.parseColor("#0E1015"))
    // 屏幕方向由前端按页面切换：播放页允许旋转，其余页面锁竖屏
    webView.addJavascriptInterface(OrientationBridge(), "EchoNative")
    // SAF 导入：选文件 / 选目录后先复制到缓存，再交给 Rust 的导入服务
    val bridge = SafBridge(this, webView) { mode -> openSystemPicker(mode) }
    safBridge = bridge
    webView.addJavascriptInterface(bridge, "EchoSaf")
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
  }
}