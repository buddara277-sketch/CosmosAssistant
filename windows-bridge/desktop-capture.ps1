$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$encoder=[System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders()|Where-Object{$_.MimeType -eq 'image/jpeg'}|Select-Object -First 1
$params=New-Object System.Drawing.Imaging.EncoderParameters(1)
$params.Param[0]=New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality,[long]48)
while($true){
 $bmp=$null;$gfx=$null;$mem=$null;$source=$null;$sourceGfx=$null
 try{
  $b=[System.Windows.Forms.SystemInformation]::VirtualScreen
  if($b.Width -lt 1 -or $b.Height -lt 1){throw 'Не удалось определить размеры рабочего стола.'}
  $scale=[Math]::Min(1.0,1440.0/$b.Width);$w=[Math]::Max(1,[int][Math]::Round($b.Width*$scale));$h=[Math]::Max(1,[int][Math]::Round($b.Height*$scale))
  $source=New-Object System.Drawing.Bitmap($b.Width,$b.Height);$sourceGfx=[System.Drawing.Graphics]::FromImage($source)
  $sourceGfx.CopyFromScreen($b.Left,$b.Top,0,0,(New-Object System.Drawing.Size($b.Width,$b.Height)),[System.Drawing.CopyPixelOperation]::SourceCopy)
  $bmp=New-Object System.Drawing.Bitmap($w,$h);$gfx=[System.Drawing.Graphics]::FromImage($bmp)
  $gfx.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
  $gfx.DrawImage($source,0,0,$w,$h)
  $mem=New-Object System.IO.MemoryStream;$bmp.Save($mem,$encoder,$params)
  [Console]::Out.WriteLine('COSMOS_FRAME:'+$b.Width+':'+$b.Height+':'+$w+':'+$h+':'+[Convert]::ToBase64String($mem.ToArray()));[Console]::Out.Flush()
 }catch{[Console]::Error.WriteLine($_.Exception.Message);[Console]::Error.Flush()}
 finally{if($mem){$mem.Dispose()};if($gfx){$gfx.Dispose()};if($bmp){$bmp.Dispose()};if($sourceGfx){$sourceGfx.Dispose()};if($source){$source.Dispose()}}
 Start-Sleep -Milliseconds 1200
}