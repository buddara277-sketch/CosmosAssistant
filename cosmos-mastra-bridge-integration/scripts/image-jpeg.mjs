import { spawn } from "node:child_process";

function isJpeg(bytes) {
  return Buffer.isBuffer(bytes) && bytes.length >= 4 &&
    bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff &&
    bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
}

const POWERSHELL_CONVERT = String.raw`
$ErrorActionPreference = 'Stop'
$inputStream = $null
$image = $null
$bitmap = $null
$outputStream = $null
try {
  Add-Type -AssemblyName System.Drawing
  $encoded = [Console]::In.ReadToEnd()
  $sourceBytes = [Convert]::FromBase64String($encoded)
  $inputStream = [System.IO.MemoryStream]::new($sourceBytes)
  $image = [System.Drawing.Image]::FromStream($inputStream, $true, $true)
  $bitmap = [System.Drawing.Bitmap]::new($image)
  $outputStream = [System.IO.MemoryStream]::new()
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
  if (-not $codec) { throw 'Windows JPEG encoder is unavailable.' }
  $encoderParameters = [System.Drawing.Imaging.EncoderParameters]::new(1)
  $encoderParameters.Param[0] = [System.Drawing.Imaging.EncoderParameter]::new([System.Drawing.Imaging.Encoder]::Quality, [long]92)
  $bitmap.Save($outputStream, $codec, $encoderParameters)
  [Console]::Out.Write([Convert]::ToBase64String($outputStream.ToArray()))
  $encoderParameters.Dispose()
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
} finally {
  if ($outputStream) { $outputStream.Dispose() }
  if ($bitmap) { $bitmap.Dispose() }
  if ($image) { $image.Dispose() }
  if ($inputStream) { $inputStream.Dispose() }
}
`;

function convertPngToJpeg(bytes) {
  if (process.platform !== "win32") {
    throw Object.assign(new Error("Преобразование PNG в JPEG выполняется штатным Windows Image Encoder и доступно в Windows."), { code: "JPEG_CONVERSION_PLATFORM_UNSUPPORTED" });
  }
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", POWERSHELL_CONVERT], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(Object.assign(new Error("Истекло время преобразования изображения в JPEG."), { code: "JPEG_CONVERSION_TIMEOUT" }));
      }
    }, 60000);
    child.stdout.setEncoding("ascii");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(Object.assign(new Error("Не удалось запустить штатный Windows JPEG Encoder: " + error.message), { code: "JPEG_CONVERSION_START_FAILED" }));
    });
    child.on("close", code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(Object.assign(new Error("Не удалось преобразовать PNG в JPEG: " + (stderr.trim() || "PowerShell завершился с кодом " + code)), { code: "JPEG_CONVERSION_FAILED" }));
        return;
      }
      const result = Buffer.from(stdout.trim(), "base64");
      if (!isJpeg(result)) {
        reject(Object.assign(new Error("Конвертер не вернул корректный JPEG."), { code: "JPEG_CONVERSION_INVALID_OUTPUT" }));
        return;
      }
      resolve(result);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(bytes.toString("base64"), "ascii");
  });
}

export async function ensureJpeg(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) {
    throw Object.assign(new Error("Получены пустые или некорректные данные изображения."), { code: "GIGACHAT_IMAGE_EMPTY" });
  }
  if (isJpeg(bytes)) return bytes;
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) {
    return convertPngToJpeg(bytes);
  }
  throw Object.assign(new Error("GigaChat вернул формат, который нельзя безопасно преобразовать в JPEG."), { code: "GIGACHAT_IMAGE_FORMAT" });
}
