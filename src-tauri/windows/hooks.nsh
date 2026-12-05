; EchoLoop 安装器挂钩（D-44）
;
; 卸载时问一句「要不要连本地数据一起删」，默认保留：
;   - 数据目录 %APPDATA%\com.bingl.echo-loop（素材副本、数据库、偏好）
;   - 安装目录由主脚本负责清理
; 静默卸载（/S）不弹窗，按保留处理，避免脚本化卸载误删用户素材。

!macro NSIS_HOOK_PREUNINSTALL
  IfSilent EchoLoopKeepData
  MessageBox MB_YESNO|MB_ICONQUESTION \
    "是否同时删除 EchoLoop 的本地数据？$\r$\n$\r$\n包括导入的素材副本、字幕与播放进度、偏好设置。$\r$\n选择「是」会一并清空，选择「否」保留在 %APPDATA%\com.bingl.echo-loop，重装后可继续使用。" \
    /SD IDNO IDYES EchoLoopWipeData IDNO EchoLoopKeepData

  EchoLoopWipeData:
    RMDir /r "$APPDATA\com.bingl.echo-loop"

  EchoLoopKeepData:
!macroend