Add-Type -AssemblyName System.Drawing

$size = 1024
$bmp = New-Object System.Drawing.Bitmap $size, $size
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.Clear([System.Drawing.Color]::Transparent)

function New-RoundedPath([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2
    $path.AddArc($x, $y, $d, $d, 180, 90)
    $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

# 底板：1024 画布上留 32px 透明边，圆角 210
$pad = 32
$plate = New-RoundedPath $pad $pad ($size - 2 * $pad) ($size - 2 * $pad) 210

$rect = New-Object System.Drawing.Rectangle 0, 0, $size, $size
$brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, ([System.Drawing.Color]::FromArgb(255, 99, 102, 241)), ([System.Drawing.Color]::FromArgb(255, 56, 189, 248)), 45
$blend = New-Object System.Drawing.Drawing2D.ColorBlend 3
$blend.Colors = @(
    [System.Drawing.Color]::FromArgb(255, 99, 102, 241),
    [System.Drawing.Color]::FromArgb(255, 139, 92, 246),
    [System.Drawing.Color]::FromArgb(255, 56, 189, 248)
)
$blend.Positions = @(0.0, 0.55, 1.0)
$brush.InterpolationColors = $blend
$g.FillPath($brush, $plate)

# 声波：7 根圆头竖条，白色
$heights = @(0.28, 0.52, 0.82, 1.0, 0.74, 0.46, 0.26)
$barW = 62
$gap = 34
$totalW = $heights.Count * $barW + ($heights.Count - 1) * $gap
$startX = ($size - $totalW) / 2
$centerY = $size / 2
$white = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)

for ($i = 0; $i -lt $heights.Count; $i++) {
    $barH = 470 * $heights[$i]
    $x = $startX + $i * ($barW + $gap)
    $y = $centerY - $barH / 2
    $r = $barW / 2
    $path = New-RoundedPath $x $y $barW $barH $r
    $g.FillPath($white, $path)
    $path.Dispose()
}

$out = "D:\workspace\ice-echo-loop\src-tauri\icons\source.png"
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
Write-Output "saved $out"