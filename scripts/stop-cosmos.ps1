$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$File = Join-Path $Root 'cosmos-mastra-bridge-integration\workspace\launcher-processes.json'

if (-not (Test-Path -LiteralPath $File)) {
    Write-Host 'No launcher process list found. Nothing to stop.'
    exit 0
}

$items = @(Get-Content -Raw -LiteralPath $File | ConvertFrom-Json)

foreach ($serviceName in @('mastra', 'proxy', 'bridge')) {
    foreach ($item in @($items | Where-Object { $_.name -eq $serviceName })) {
        $proc = Get-Process -Id ([int]$item.pid) -ErrorAction SilentlyContinue
        if (-not $proc) {
            Write-Host "$($item.name): already stopped"
            continue
        }

        try {
            $cmd = (Get-CimInstance Win32_Process -Filter "ProcessId = $($item.pid)" -ErrorAction Stop).CommandLine
            $expected = switch ($item.name) {
                'bridge' { 'server.js' }
                'proxy'  { 'gpt2giga.exe' }
                'mastra' { 'mastra-http.mjs' }
                default  { '' }
            }

            if ($expected -and $cmd -like "*$expected*") {
                Stop-Process -Id ([int]$item.pid) -Force
                Write-Host "$($item.name): stopped"
            }
            else {
                Write-Host "$($item.name): PID belongs to another process; skipped"
            }
        }
        catch {
            Write-Host "$($item.name): could not verify or stop process: $($_.Exception.Message)"
        }
    }
}

Remove-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
Write-Host 'Done. Unrelated processes were not touched.'
