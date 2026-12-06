package com.bingl.echo_loop

import android.content.pm.ActivityInfo
import android.graphics.Color
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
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
  }
}