param(
  [string]$State = "",
  [string]$Out = ""
)

$exe = "D:\workspace\ice-echo-loop\src-tauri\target\release\echo-loop.exe"
$root = "D:\workspace\ice-echo-loop"

if ($State -ne "") {
  py -3 "$root\scripts\set-window-state.py" $State | Out-Null
}

Add-Type -Namespace Win32 -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
[DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
public struct RECT { public int Left, Top, Right, Bottom; }
'@

$p = Start-Process -FilePath $exe -PassThru
Start-Sleep -Seconds 4
$p.Refresh()

$rect = New-Object Win32.Win+RECT
$ok = [Win32.Win]::GetWindowRect($p.MainWindowHandle, [ref]$rect)
$zoom = [Win32.Win]::IsZoomed($p.MainWindowHandle)

$result = [ordered]@{
  pid       = $p.Id
  title     = $p.MainWindowTitle
  rectOk    = $ok
  left      = $rect.Left
  top       = $rect.Top
  width     = $rect.Right - $rect.Left
  height    = $rect.Bottom - $rect.Top
  maximized = $zoom
}

if (-not $p.HasExited) {
  $p.CloseMainWindow() | Out-Null
  Start-Sleep -Seconds 3
  $p.Refresh()
  $result.exited = $p.HasExited
}

$result | ConvertTo-Json -Compress
if ($Out -ne "") { $result | ConvertTo-Json | Set-Content -LiteralPath $Out -Encoding UTF8 }