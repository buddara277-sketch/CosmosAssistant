$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$File = Join-Path $Root 'cosmos-mastra-bridge-integration\workspace\launcher-processes.json'
$TokenFile = Join-Path $env:USERPROFILE '.cosmos-pc-bridge\access-token'

function Stop-VerifiedMastraListener {
  $listener = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 8091 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $listener) { Write-Host 'Mastra: порт 8091 свободен.'; return $true }
  $targetPid = [int]$listener.OwningProcess
  $processInfo = Get-CimInstance -Query "SELECT ProcessId, Name, CommandLine FROM Win32_Process WHERE ProcessId = $targetPid" -ErrorAction SilentlyContinue
  if (-not $processInfo -or $processInfo.Name -ne 'node.exe' -or [string]::IsNullOrWhiteSpace([string]$processInfo.CommandLine) -or $processInfo.CommandLine -notmatch '(?i)(^|[\s\\/])scripts[\\/]mastra-http\.mjs([\s"'']|$)') {
    Write-Host "Mastra: PID $targetPid не прошёл проверку процесса; оставлен без изменений." -ForegroundColor Yellow
    return $false
  }
  if (-not (Test-Path -LiteralPath $TokenFile)) {
    Write-Host "Mastra: токен не найден; PID $targetPid не остановлен." -ForegroundColor Yellow
    return $false
  }
  $token = (Get-Content -Raw -LiteralPath $TokenFile).Trim()
  if (-not $token) { Write-Host 'Mastra: файл токена пуст; процесс не остановлен.' -ForegroundColor Yellow; return $false }
  try {
    $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8091/health' -Headers @{ Authorization = "Bearer $token" } -TimeoutSec 4
  } catch {
    Write-Host "Mastra: авторизованная проверка /health не прошла; PID $targetPid не остановлен." -ForegroundColor Yellow
    return $false
  }
  if ($health.ok -ne $true -or $health.mastra.online -ne $true -or $health.mastra.version -notin @('0.1.4', '0.1.5')) {
    Write-Host "Mastra: ответ /health не соответствует известному Cosmos API; PID $targetPid не остановлен." -ForegroundColor Yellow
    return $false
  }
  Write-Host "Mastra: подтверждён локальный Cosmos API версии $($health.mastra.version), PID $targetPid. Останавливаю." -ForegroundColor Cyan
  Stop-Process -Id $targetPid -Force -ErrorAction Stop
  for ($attempt = 0; $attempt -lt 20; $attempt++) {
    if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 250
  }
  $stillListening = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 8091 -State Listen -ErrorAction SilentlyContinue
  if ($stillListening) { Write-Host 'Mastra: порт 8091 всё ещё занят; требуется ручная диагностика.' -ForegroundColor Red; return $false }
  Write-Host "Mastra: PID $targetPid остановлен, порт 8091 освобождён." -ForegroundColor Green
  return $true
}

if (-not (Test-Path -LiteralPath $File)) {
  Write-Host 'Реестр launcher-processes.json отсутствует. Проверяю только Mastra на 127.0.0.1:8091 по PID, командной строке и авторизованному /health.' -ForegroundColor Yellow
  if (-not (Stop-VerifiedMastraListener)) { exit 1 }
  Write-Host 'Done. Bridge и Proxy не затрагивались.'
  exit 0
}

try { $items = @(Get-Content -Raw -LiteralPath $File | ConvertFrom-Json) }
catch { Write-Error "Launcher process list is unreadable; preserving it. $($_.Exception.Message)"; exit 1 }
$remaining = [System.Collections.Generic.List[object]]::new()
foreach ($serviceName in @('mastra', 'proxy', 'bridge')) {
  foreach ($item in @($items | Where-Object { $_.name -eq $serviceName })) {
    $targetPid = 0
    if (-not [int]::TryParse([string]$item.pid, [ref]$targetPid) -or $targetPid -le 0) {
      Write-Host "$($serviceName): invalid PID record; retained" -ForegroundColor Yellow
      $remaining.Add($item); continue
    }
    $proc = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
    if (-not $proc) { Write-Host "$($serviceName): already stopped"; continue }
    try {
      $processInfo = Get-CimInstance -Query "SELECT ProcessId, Name, CommandLine FROM Win32_Process WHERE ProcessId = $targetPid" -ErrorAction Stop
      $cmd = [string]$processInfo.CommandLine
      $processName = [string]$processInfo.Name
      $expected = switch ($serviceName) {
        'bridge' { $processName -eq 'node.exe' -and $cmd -match '(?i)(^|[\s\\/])server\.js([\s"'']|$)' }
        'proxy' { $processName -eq 'gpt2giga.exe' }
        'mastra' { $processName -eq 'node.exe' -and $cmd -match '(?i)(^|[\s\\/])scripts[\\/]mastra-http\.mjs([\s"'']|$)' }
        default { $false }
      }
      if (-not $expected -or [string]::IsNullOrWhiteSpace($cmd)) {
        Write-Host "$($serviceName): PID $targetPid ownership not confirmed; untouched and retained" -ForegroundColor Yellow
        $remaining.Add($item); continue
      }
      Stop-Process -Id $targetPid -Force -ErrorAction Stop
      $stopped = $false
      for ($attempt = 0; $attempt -lt 20; $attempt++) {
        if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { $stopped = $true; break }
        Start-Sleep -Milliseconds 250
      }
      if ($stopped) { Write-Host "$($serviceName): stopped (PID $targetPid)" }
      else { Write-Host "$($serviceName): PID $targetPid did not exit; record retained" -ForegroundColor Yellow; $remaining.Add($item) }
    } catch {
      Write-Host "$($serviceName): could not verify or stop PID $targetPid; record retained. $($_.Exception.Message)" -ForegroundColor Yellow
      $remaining.Add($item)
    }
  }
}
foreach ($item in @($items | Where-Object { $_.name -notin @('mastra', 'proxy', 'bridge') })) { $remaining.Add($item) }
if ($remaining.Count -gt 0) {
  $tempFile = "$File.tmp"
  $remaining | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $tempFile -Encoding UTF8
  Move-Item -LiteralPath $tempFile -Destination $File -Force
  Write-Host "$($remaining.Count) process record(s) retained for safe recovery." -ForegroundColor Yellow
} else { Remove-Item -LiteralPath $File -Force }
Write-Host 'Done. Unrelated processes were not touched.'
