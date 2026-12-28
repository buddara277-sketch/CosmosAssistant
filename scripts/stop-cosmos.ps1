# Stop only processes recorded by this Cosmos launcher.
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$File = Join-Path $Root 'cosmos-mastra-bridge-integration\workspace\launcher-processes.json'

if (-not (Test-Path -LiteralPath $File)) {
    Write-Host 'No launcher process list found. Nothing to stop.'
    exit 0
}

try {
    $raw = Get-Content -Raw -LiteralPath $File
    $parsed = ConvertFrom-Json -InputObject $raw -ErrorAction Stop
} catch {
    Write-Host "Launcher process list is invalid JSON; refusing to stop unverified processes: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

function Get-ScalarValues {
    param([object]$Value)

    if ($null -eq $Value) { return }
    if ($Value -is [System.Array] -or $Value -is [System.Collections.IList]) {
        foreach ($entry in $Value) { Get-ScalarValues -Value $entry }
        return
    }
    Write-Output -NoEnumerate $Value
}

$records = @(Get-ScalarValues -Value $parsed)
$failed = $false

foreach ($serviceName in @('mastra', 'proxy', 'bridge')) {
    foreach ($item in $records) {
        if ($null -eq $item -or [string]$item.name -ne $serviceName) { continue }

        $pidValues = @(Get-ScalarValues -Value $item.pid)
        if ($pidValues.Count -eq 0) {
            Write-Host "${serviceName}: no PID recorded; skipped" -ForegroundColor Yellow
            continue
        }

        foreach ($pidValue in $pidValues) {
            $processId = 0
            if (-not [int]::TryParse([string]$pidValue, [ref]$processId) -or $processId -le 0) {
                Write-Host "${serviceName}: invalid PID value; skipped" -ForegroundColor Yellow
                continue
            }

            $proc = Get-Process -Id $processId -ErrorAction SilentlyContinue
            if (-not $proc) {
                Write-Host "$serviceName (PID $processId): already stopped"
                continue
            }

            try {
                $processInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction Stop
                $cmd = [string]$processInfo.CommandLine
                $expected = switch ($serviceName) {
                    'bridge' { 'server.js' }
                    'proxy'  { 'gpt2giga.exe' }
                    'mastra' { 'mastra-http.mjs' }
                }

                if ($cmd -and $cmd.IndexOf($expected, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                    Stop-Process -Id $processId -Force -ErrorAction Stop
                    Write-Host "$serviceName (PID $processId): stopped"
                } else {
                    Write-Host "$serviceName (PID $processId): command line does not match; skipped" -ForegroundColor Yellow
                }
            } catch {
                $failed = $true
                Write-Host "$serviceName (PID $processId): could not verify or stop process: $($_.Exception.Message)" -ForegroundColor Red
            }
        }
    }
}

if ($failed) {
    Write-Host 'One or more recorded processes could not be verified or stopped. Process list retained for inspection.' -ForegroundColor Red
    exit 1
}

Remove-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
Write-Host 'Done. Unrelated processes were not touched.'
