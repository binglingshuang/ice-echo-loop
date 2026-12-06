# 生成 Android 启动图标与启动屏 logo（EchoLoop 声波标识）
# 用法：pwsh -File scripts/make-android-icons.ps1
# 产物直接覆盖 src-tauri/gen/android/app/src/main/res 下的 mipmap / drawable 资源。

Add-Type -AssemblyName System.Drawing

$res = "D:\workspace\ice-echo-loop\src-tauri\gen\android\app\src\main\res"
$srcIcon = "D:\workspace\ice-echo-loop\src-tauri\icons\source.png"

$c1 = [System.Drawing.Color]::FromArgb(255, 99, 102, 241)   # #6366f1
$c2 = [System.Drawing.Color]::FromArgb(255, 139, 92, 246)   # #8b5cf6
$c3 = [System.Drawing.Color]::FromArgb(255, 56, 189, 248)   # #38bdf8
$white = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)

# 声波几何（与 make-icon.ps1 同一套比例）
$relBarW = 62.0 / 1024
$relGap = 34.0 / 1024
$relMaxH = 470.0 / 1024
$heights = @(0.28, 0.52, 0.82, 1.0, 0.74, 0.46, 0.26)

function New-GradientBrush([single]$x, [single]$y, [single]$w, [single]$h) {
    $rect = New-Object System.Drawing.RectangleF $x, $y, $w, $h
    $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, $c1, $c3, 45
    $blend = New-Object System.Drawing.Drawing2D.ColorBlend 3
    $blend.Colors = @($c1, $c2, $c3)
    $blend.Positions = @(0.0, 0.55, 1.0)
    $brush.InterpolationColors = $blend
    return $brush
}

function New-RoundedPath([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = [Math]::Min($r * 2, [Math]::Min($w, $h))
    $path.AddArc($x, $y, $d, $d, 180, 90)
    $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

# 在 (cx, cy) 为中心、总宽 waveWidth 的区域内画声波
function Add-SoundWave($g, [single]$cx, [single]$cy, [single]$waveWidth) {
    $scale = $waveWidth / (7 * $relBarW + 6 * $relGap)
    $barW = [single]($relBarW * $scale)
    $gap = [single]($relGap * $scale)
    $maxH = [single]($relMaxH * $scale)
    $totalW = 7 * $barW + 6 * $gap
    $startX = $cx - $totalW / 2
    for ($i = 0; $i -lt 7; $i++) {
        $barH = $maxH * $heights[$i]
        $x = $startX + $i * ($barW + $gap)
        $y = $cy - $barH / 2
        $path = New-RoundedPath $x $y $barW $barH ($barW / 2)
        $g.FillPath($white, $path)
        $path.Dispose()
    }
}

function Save-Png($bmp, [string]$path) {
    $dir = Split-Path -Parent $path
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
}

function New-Canvas([int]$size) {
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $bmp.SetResolution(72, 72)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    return @($bmp, $g)
}

# 1) 传统图标：直接缩放带圆角底板的 source.png
$densities = @{ "mdpi" = 48; "hdpi" = 72; "xhdpi" = 96; "xxhdpi" = 144; "xxxhdpi" = 192 }
$source = [System.Drawing.Image]::FromFile($srcIcon)
foreach ($d in $densities.Keys) {
    $s = $densities[$d]
    $c = New-Canvas $s
    $bmp = $c[0]; $g = $c[1]
    $g.Clear([System.Drawing.Color]::Transparent)
    $g.DrawImage($source, (New-Object System.Drawing.Rectangle 0, 0, $s, $s))
    Save-Png $bmp "$res\mipmap-$d\ic_launcher.png"
    $g.Dispose(); $bmp.Dispose()

    # 圆形图标
    $c = New-Canvas $s
    $bmp = $c[0]; $g = $c[1]
    $g.Clear([System.Drawing.Color]::Transparent)
    $circle = New-Object System.Drawing.Drawing2D.GraphicsPath
    $circle.AddEllipse(0, 0, $s, $s)
    $gb = New-GradientBrush 0 0 $s $s
    $g.FillPath($gb, $circle)
    $g.SetClip($circle)
    Add-SoundWave $g ($s / 2) ($s / 2) ($s * 0.62)
    Save-Png $bmp "$res\mipmap-$d\ic_launcher_round.png"
    $gb.Dispose(); $circle.Dispose(); $g.Dispose(); $bmp.Dispose()

    # 自适应图标前景（108dp 画布，声波占画布 50% 宽，落在 72dp 安全区内）
    $f = [int]($s * 108 / 48)
    $c = New-Canvas $f
    $bmp = $c[0]; $g = $c[1]
    $g.Clear([System.Drawing.Color]::Transparent)
    Add-SoundWave $g ($f / 2) ($f / 2) ($f * 0.50)
    Save-Png $bmp "$res\mipmap-$d\ic_launcher_foreground.png"
    $g.Dispose(); $bmp.Dispose()
}
$source.Dispose()

# 2) 启动屏 logo（xxhdpi 288px ≈ 96dp）
$c = New-Canvas 288
$bmp = $c[0]; $g = $c[1]
$g.Clear([System.Drawing.Color]::Transparent)
$plate = New-RoundedPath 2 2 284 284 60
$gb = New-GradientBrush 0 0 288 288
$g.FillPath($gb, $plate)
$g.SetClip($plate)
Add-SoundWave $g 144 144 (288 * 0.62)
Save-Png $bmp "$res\drawable-xxhdpi\splash_logo.png"
$gb.Dispose(); $plate.Dispose(); $g.Dispose(); $bmp.Dispose()

Write-Output "android icons written to $res"