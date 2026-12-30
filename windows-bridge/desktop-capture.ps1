param([switch]$SelfTest)

$ErrorActionPreference = 'Stop'

try {
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName System.Windows.Forms

    $encoder = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
        Where-Object { $_.MimeType -eq 'image/jpeg' } |
        Select-Object -First 1

    if (-not $encoder) {
        throw 'Кодек JPEG не найден в System.Drawing.'
    }

    $params = [System.Drawing.Imaging.EncoderParameters]::new(1)
    $params.Param[0] = [System.Drawing.Imaging.EncoderParameter]::new(
        [System.Drawing.Imaging.Encoder]::Quality,
        [long]48
    )

    if ($SelfTest) {
        $testBitmap = $null
        $testGraphics = $null
        $testStream = $null

        try {
            $testBitmap = [System.Drawing.Bitmap]::new(2, 2)
            $testGraphics = [System.Drawing.Graphics]::FromImage($testBitmap)
            $testStream = [System.IO.MemoryStream]::new()
            $testBitmap.Save($testStream, $encoder, $params)

            if ($testStream.Length -le 0) {
                throw 'Проверка JPEG-кодирования вернула пустой поток.'
            }

            [Console]::Out.WriteLine('COSMOS_CAPTURE_SELFTEST_OK')
            return
        }
        finally {
            if ($testStream) { $testStream.Dispose() }
            if ($testGraphics) { $testGraphics.Dispose() }
            if ($testBitmap) { $testBitmap.Dispose() }
            if ($params) { $params.Dispose() }
        }
    }
}
catch {
    if ($SelfTest) { throw }
    [Console]::Error.WriteLine('COSMOS_CAPTURE_STARTUP_ERROR: ' + $_.ToString())
    [Console]::Error.Flush()
    exit 1
}

while ($true) {
    $bmp = $null
    $gfx = $null
    $mem = $null
    $source = $null
    $sourceGfx = $null

    try {
        $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
        if ($b.Width -lt 1 -or $b.Height -lt 1) {
            throw 'Не удалось определить размеры рабочего стола.'
        }

        $scale = [Math]::Min(1.0, 1440.0 / $b.Width)
        $w = [Math]::Max(1, [int][Math]::Round($b.Width * $scale))
        $h = [Math]::Max(1, [int][Math]::Round($b.Height * $scale))

        $source = [System.Drawing.Bitmap]::new($b.Width, $b.Height)
        $sourceGfx = [System.Drawing.Graphics]::FromImage($source)
        $sourceGfx.CopyFromScreen(
            $b.Left,
            $b.Top,
            0,
            0,
            [System.Drawing.Size]::new($b.Width, $b.Height),
            [System.Drawing.CopyPixelOperation]::SourceCopy
        )

        $bmp = [System.Drawing.Bitmap]::new($w, $h)
        $gfx = [System.Drawing.Graphics]::FromImage($bmp)
        $gfx.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
        $gfx.DrawImage($source, 0, 0, $w, $h)

        $mem = [System.IO.MemoryStream]::new()
        $bmp.Save($mem, $encoder, $params)

        [Console]::Out.WriteLine(
            'COSMOS_FRAME:' + $b.Width + ':' + $b.Height + ':' + $w + ':' + $h + ':' +
            [Convert]::ToBase64String($mem.ToArray())
        )
        [Console]::Out.Flush()
    }
    catch {
        [Console]::Error.WriteLine($_.Exception.Message)
        [Console]::Error.Flush()
    }
    finally {
        if ($mem) { $mem.Dispose() }
        if ($gfx) { $gfx.Dispose() }
        if ($bmp) { $bmp.Dispose() }
        if ($sourceGfx) { $sourceGfx.Dispose() }
        if ($source) { $source.Dispose() }
    }

    Start-Sleep -Milliseconds 1200
}