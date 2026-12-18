$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$File = Join-Path $Root 'cosmos-mastra-bridge-integration\workspace\launcher-processes.json'
if (-not (Test-Path -LiteralPath $File)) { Write-Host 'No launcher process list found. Nothing to stop.'; exit 0 }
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
