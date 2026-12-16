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
        $pidValue = [int]$item.pid
        $proc = Get-Process -Id $pidValue -ErrorAction SilentlyContinue
        if (-not $proc) {
            Write-Host "$($item.name): already stopped"
            continue
        }

        try {
            $wmi = Get-CimInstance Win32_Process -Filter "ProcessId = $pidValue" -ErrorAction Stop
            $cmd = [string]$wmi.CommandLine
            $expected = switch ($item.name) {
                'bridge' { 'server\.js' }
                'proxy'  { 'gpt2giga' }
                'mastra' { 'mastra-http\.mjs' }
                default  { '(?!)' }
            }
            $sameService = $cmd -match $expected
            $sameInstallation = $false

            if ($item.name -eq 'proxy') {
                # Proxy is launched from this installation's private virtualenv.
                $sameInstallation = $cmd.IndexOf($Root, [StringComparison]::OrdinalIgnoreCase) -ge 0
            }
            else {
                # Node's command line does not include its working directory.
                # For Node services, additionally require the PID's process start
                # time to match the launch record, preventing PID-reuse termination.
                $recordedStart = [DateTime]::Parse($item.startedAt).ToLocalTime()
                $actualStart = $proc.StartTime
                $deltaSeconds = [Math]::Abs(($actualStart - $recordedStart).TotalSeconds)
                $sameInstallation = $deltaSeconds -le 30
            }

            if ($sameInstallation -and $sameService) {
                Stop-Process -Id $pidValue -Force
                Write-Host "$($item.name): stopped (PID $pidValue)"
            }
            else {
                Write-Host "$($item.name): identity did not match this launch record; skipped" -ForegroundColor Yellow
            }
        }
        catch {
            Write-Host "$($item.name): could not verify or stop process: $($_.Exception.Message)" -ForegroundColor Yellow
        }
    }
}

Remove-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
Write-Host 'Done. Only verified Cosmos processes were stopped.'
