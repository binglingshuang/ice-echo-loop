package com.bingl.echo_loop

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * SAF 桥：系统文件选择器 → 应用私有缓存 → 交给 Rust 的同一套导入逻辑。
 *
 * - 走 ACTION_OPEN_DOCUMENT / ACTION_OPEN_DOCUMENT_TREE，不需要任何存储权限；
 * - 选中的 content:// 先按字节复制到 cache/saf-import/<时间戳>/，进度实时回传前端；
 * - 复制完成后把缓存路径交给 import_start，去重 / 空间预检 / 取消都由 Rust 处理；
 * - 导入结束（成功或取消）前端调 cleanup() 删掉整个暂存目录；
 * - 应用启动时也会清一次，避免上次异常退出留下垃圾。
 */
class SafBridge(
  private val activity: Activity,
  private val webView: WebView,
  private val launchPicker: (String) -> Unit,
) {
  private val stagingRoot = File(activity.cacheDir, "saf-import")
  private val worker = Executors.newSingleThreadExecutor()
  private val cancelFlag = AtomicBoolean(false)

  @Volatile
  private var busy = false

  init {
    cleanStaging()
  }

  @JavascriptInterface
  fun pickFiles() {
    start("files")
  }

  @JavascriptInterface
  fun pickFolder() {
    start("folder")
  }

  @JavascriptInterface
  fun cancel() {
    cancelFlag.set(true)
  }

  @JavascriptInterface
  fun cleanup() {
    if (busy) return
    cleanStaging()
  }

  private fun start(mode: String) {
    if (busy) {
      emitError("已有导入正在进行")
      return
    }
    cleanStaging()
    activity.runOnUiThread { launchPicker(mode) }
  }

  /** 单个文件的用途（配字幕 / 重新导入）：只回传第一个路径。 */
  @JavascriptInterface
  fun pickSingleFile() {
    start("file")
  }

  /** 由 Activity 的 ActivityResult 回调转进来。 */
  fun onPicked(mode: String, resultCode: Int, data: Intent?) {
    if (resultCode != Activity.RESULT_OK || data == null) {
      emitDone(JSONArray(), null, true, JSONArray())
      return
    }

    val uris = mutableListOf<Uri>()
    val clip = data.clipData
    if (clip != null && clip.itemCount > 0) {
      for (i in 0 until clip.itemCount) {
        clip.getItemAt(i)?.uri?.let { uris.add(it) }
      }
    } else {
      data.data?.let { uris.add(it) }
    }

    if (uris.isEmpty()) {
      emitDone(JSONArray(), null, true, JSONArray())
      return
    }

    busy = true
    cancelFlag.set(false)
    worker.execute { stage(mode, uris) }
  }

  fun emitError(message: String) {
    emit(JSONObject().put("type", "error").put("message", message))
  }

  private fun stage(mode: String, uris: List<Uri>) {
    val jobDir = File(stagingRoot, System.currentTimeMillis().toString())
    val staged = JSONArray()
    val errors = JSONArray()

    try {
      if (!jobDir.mkdirs()) {
        emitError("无法创建暂存目录，请检查可用空间")
        busy = false
        return
      }

      val entries = mutableListOf<DocEntry>()
      for (uri in uris) {
        if (mode == "folder") {
          collectFolderEntries(uri, entries, errors)
        } else {
          val name = displayName(uri) ?: "未命名文件"
          entries.add(DocEntry(uri, name, sizeOf(uri)))
        }
      }

      if (entries.isEmpty()) {
        emitDone(JSONArray(), null, false, errors)
        cleanStaging()
        busy = false
        return
      }

      val total = entries.sumOf { it.size }

      // 空间预检：暂存要占 1 份，Rust 导入按 1.2 倍余量再占 1.2 份，
      // 合计约 2.2 倍；口径与桌面一致（同样 1.2 倍余量），只是多了暂存这一份。
      if (total > 0) {
        val available = try {
          android.os.StatFs(jobDir.absolutePath).availableBytes
        } catch (_: Exception) {
          -1L
        }
        val required = (total * 2.2).toLong()
        if (available >= 0 && available < required) {
          jobDir.deleteRecursively()
          emitError(
            "空间不足：需要 ${formatSize(required)}，可用 ${formatSize(available)}" +
              "（导入会先复制一份临时文件，请预留约文件大小 2.2 倍的空间）",
          )
          busy = false
          return
        }
      }

      val names = mutableSetOf<String>()
      var copied = 0L
      var lastEmit = 0L

      for ((index, entry) in entries.withIndex()) {
        if (cancelFlag.get()) {
          jobDir.deleteRecursively()
          emitDone(JSONArray(), null, true, JSONArray())
          busy = false
          return
        }

        val target = uniqueTarget(jobDir, entry.name, names)
        var failed: String? = null
        var output: java.io.BufferedOutputStream? = null

        try {
          output = target.outputStream().buffered()
          activity.contentResolver.openInputStream(entry.uri).use { input ->
            if (input == null) {
              failed = "无法读取该文件（可能已被移动或没有访问权限）"
            } else {
              val buffer = ByteArray(64 * 1024)
              while (true) {
                if (cancelFlag.get()) throw CanceledException()
                val read = input.read(buffer)
                if (read <= 0) break
                output!!.write(buffer, 0, read)
                copied += read
                val now = System.currentTimeMillis()
                if (now - lastEmit >= 120) {
                  lastEmit = now
                  emitProgress(entry.name, index, entries.size, copied, total)
                }
              }
            }
          }
          output.flush()
        } catch (e: CanceledException) {
          try {
            output?.close()
          } catch (_: Exception) {
          }
          jobDir.deleteRecursively()
          emitDone(JSONArray(), null, true, JSONArray())
          busy = false
          return
        } catch (e: Exception) {
          failed = "复制失败：${e.message ?: e.javaClass.simpleName}"
        } finally {
          try {
            output?.close()
          } catch (_: Exception) {
          }
        }

        if (failed != null) {
          target.delete()
          errors.put(JSONObject().put("name", entry.name).put("reason", failed))
        } else {
          staged.put(target.absolutePath)
        }

        emitProgress(entry.name, index, entries.size, copied, total)
      }

      val stagingDir = if (mode == "folder") jobDir.absolutePath else null
      emitDone(staged, stagingDir, false, errors)
    } catch (e: Exception) {
      errors.put(
        JSONObject()
          .put("name", "")
          .put("reason", "读取失败：${e.message ?: e.javaClass.simpleName}"),
      )
      jobDir.deleteRecursively()
      emitDone(JSONArray(), null, false, errors)
    } finally {
      busy = false
    }
  }

  private fun collectFolderEntries(treeUri: Uri, out: MutableList<DocEntry>, errors: JSONArray) {
    try {
      val rootId = DocumentsContract.getTreeDocumentId(treeUri)
      val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, rootId)
      val projection = arrayOf(
        DocumentsContract.Document.COLUMN_DOCUMENT_ID,
        DocumentsContract.Document.COLUMN_DISPLAY_NAME,
        DocumentsContract.Document.COLUMN_MIME_TYPE,
        DocumentsContract.Document.COLUMN_SIZE,
      )
      activity.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
        while (cursor.moveToNext()) {
          val docId = cursor.getString(0)
          val name = cursor.getString(1) ?: continue
          val mime = cursor.getString(2)
          if (mime == DocumentsContract.Document.MIME_TYPE_DIR) continue // 与桌面一致：只导入所选目录这一层
          if (!isSupported(name)) continue
          val size = if (cursor.isNull(3)) 0L else cursor.getLong(3)
          out.add(
            DocEntry(
              DocumentsContract.buildDocumentUriUsingTree(treeUri, docId),
              name,
              size,
            ),
          )
        }
      }
    } catch (e: Exception) {
      errors.put(JSONObject().put("name", "").put("reason", "读取文件夹失败：${e.message}"))
    }
  }

  private fun displayName(uri: Uri): String? {
    return try {
      activity.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
        ?.use { cursor ->
          if (cursor.moveToFirst()) cursor.getString(0) else null
        }
    } catch (_: Exception) {
      null
    }
  }

  private fun sizeOf(uri: Uri): Long {
    return try {
      activity.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)
        ?.use { cursor ->
          if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getLong(0) else 0L
        } ?: 0L
    } catch (_: Exception) {
      0L
    }
  }

  private fun uniqueTarget(dir: File, rawName: String, used: MutableSet<String>): File {
    var name = rawName.replace('\u0000', '_').replace('/', '_').replace('\\', '_').trim()
    if (name.isEmpty() || name == "." || name == "..") name = "未命名文件"
    val dot = name.lastIndexOf('.')
    val stem = if (dot > 0) name.substring(0, dot) else name
    val ext = if (dot > 0) name.substring(dot) else ""

    var candidate = name
    var counter = 2
    while (!used.add(candidate.lowercase())) {
      candidate = "$stem ($counter)$ext"
      counter += 1
    }
    return File(dir, candidate)
  }

  private fun isSupported(name: String): Boolean {
    val ext = name.substringAfterLast('.', "").lowercase()
    return ext in MEDIA_EXT || ext in SUBTITLE_EXT
  }

  /** 与 Rust 侧 `format_size` 同一口径，两端提示里的数字看起来一致。 */
  private fun formatSize(bytes: Long): String {
    val gb = 1024.0 * 1024.0 * 1024.0
    val mb = 1024.0 * 1024.0
    val value = bytes.coerceAtLeast(0).toDouble()
    return if (value >= gb) {
      String.format(java.util.Locale.US, "%.1f GB", value / gb)
    } else {
      String.format(java.util.Locale.US, "%.0f MB", (value / mb).coerceAtLeast(0.1))
    }
  }

  private fun emitProgress(
    fileName: String,
    index: Int,
    total: Int,
    copiedBytes: Long,
    totalBytes: Long,
  ) {
    emit(
      JSONObject()
        .put("type", "progress")
        .put("fileName", fileName)
        .put("index", index + 1)
        .put("total", total)
        .put("copiedBytes", copiedBytes)
        .put("totalBytes", totalBytes),
    )
  }

  private fun emitDone(
    paths: JSONArray,
    stagingDir: String?,
    canceled: Boolean,
    errors: JSONArray,
  ) {
    val payload = JSONObject()
      .put("type", "done")
      .put("paths", paths)
      .put("canceled", canceled)
      .put("errors", errors)
    if (stagingDir != null) payload.put("stagingDir", stagingDir)
    emit(payload)
  }

  private fun emit(payload: JSONObject) {
    val script = "window.__echoSafEmit(" + JSONObject.quote(payload.toString()) + ")"
    activity.runOnUiThread {
      try {
        webView.evaluateJavascript(script, null)
      } catch (_: Exception) {
      }
    }
  }

  private fun cleanStaging() {
    try {
      if (stagingRoot.exists()) stagingRoot.deleteRecursively()
    } catch (_: Exception) {
    }
  }

  private class CanceledException : Exception()

  private data class DocEntry(val uri: Uri, val name: String, val size: Long)

  companion object {
    private val MEDIA_EXT = setOf(
      "mp4", "mkv", "webm", "mp3", "m4a", "aac", "wav", "flac", "ogg",
    )
    private val SUBTITLE_EXT = setOf("srt", "vtt", "txt")
  }
}