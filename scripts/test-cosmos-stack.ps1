[CmdletBinding()]
param(
    [switch]$SkipEdge,
    [string]$EdgeTestUrl = 'https://example.com'
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$BridgeBase = 'http://127.0.0.1:47821'
$MastraBase = 'http://127.0.0.1:8091'
$ProxyBase = 'http://127.0.0.1:8090'
$Results = [System.Collections.Generic.List[object]]::new()
$Failed = $false

function Add-Result([string]$Name, [bool]$Ok, [string]$Details) {
    $script:Results.Add([pscustomobject]@{ Check = $Name; Status = if ($Ok) { 'PASS' } else { 'FAIL' }; Details = $Details })
    if (-not $Ok) { $script:Failed = $true }
}

function Read-EnvValue([string]$File, [string]$Name) {
    if (-not (Test-Path -LiteralPath $File)) { return $null }
    $pattern = '^\s*' + [regex]::Escape($Name) + '\s*=\s*(.*)

function Add-SkipResult([string]$Name, [string]$Details) {
    $script:Results.Add([pscustomobject]@{ Check = $Name; Status = 'SKIP'; Details = $Details })
}

function Invoke-JsonGet([string]$Uri, [hashtable]$Headers = @{}, [int]$TimeoutSec = 10) {
    return Invoke-RestMethod -Method Get -Uri $Uri -Headers $Headers -TimeoutSec $TimeoutSec
}

function Invoke-JsonPost([string]$Uri, [hashtable]$Headers, [object]$Body, [int]$TimeoutSec = 110) {
    $json = $Body | ConvertTo-Json -Depth 12 -Compress
    return Invoke-RestMethod -Method Post -Uri $Uri -Headers $Headers -ContentType 'application/json; charset=utf-8' -Body $json -TimeoutSec $TimeoutSec
}

Write-Host ''
Write-Host 'COSMOS ASSISTANT — ЕДИНАЯ ПРОВЕРКА СТЕКА' -ForegroundColor Cyan
Write-Host 'Проверка не останавливает и не перезапускает процессы.' -ForegroundColor DarkGray
Write-Host ''

# Bridge: unauthenticated liveness, then authenticated version/status.
$bridgeTokenPath = Join-Path $env:USERPROFILE '.cosmos-pc-bridge\access-token'
$bridgeToken = $null
try {
    $ping = Invoke-JsonGet "$BridgeBase/api/ping"
    if (-not $ping.ok) { throw 'Bridge /api/ping вернул неожиданный ответ.' }
    Add-Result 'Bridge HTTP' $true 'Порт 47821 отвечает.'
} catch {
    Add-Result 'Bridge HTTP' $false $_.Exception.Message
}

if (Test-Path -LiteralPath $bridgeTokenPath) {
    $bridgeToken = (Get-Content -Raw -LiteralPath $bridgeTokenPath).Trim()
}
if (-not $bridgeToken) {
    Add-Result 'Bridge token' $false "Не найден непустой токен: $bridgeTokenPath"
} else {
    $bridgeHeaders = @{ Authorization = "Bearer $bridgeToken" }
    try {
        $bridgeStatus = Invoke-JsonGet "$BridgeBase/api/status" $bridgeHeaders
        if ($bridgeStatus.version -ne '0.7.13') {
            throw "Обнаружена версия Bridge '$($bridgeStatus.version)', ожидалась 0.7.13."
        }
        Add-Result 'Bridge auth/version' $true "Авторизация работает; версия $($bridgeStatus.version); Node $($bridgeStatus.node)."
    } catch {
        Add-Result 'Bridge auth/version' $false $_.Exception.Message
    }

    try {
        $health = Invoke-JsonGet "$MastraBase/health" $bridgeHeaders
        if ($health.mastra.version -ne '0.1.5') {
            throw "Обнаружена версия Mastra '$($health.mastra.version)', ожидалась 0.1.5."
        }
        if (-not $health.mastra.online) {
            throw 'Mastra health endpoint доступен, но Mastra сообщает offline.'
        }
        Add-Result 'Mastra health/version' $true "Mastra $($health.mastra.version) ONLINE."
    } catch {
        Add-Result 'Mastra health/version' $false $_.Exception.Message
    }
}

# Proxy: load the shared local API key without ever printing it.
$proxyEnv = Join-Path $Root 'gpt2giga-proxy\.env'
$proxyKey = Read-EnvValue $proxyEnv 'GPT2GIGA_API_KEY'
if (-not $proxyKey -or $proxyKey -match 'replace-with|your-|placeholder') {
    Add-Result 'GigaChat Proxy' $false "GPT2GIGA_API_KEY не найден или не заполнен в $proxyEnv"
} else {
    try {
        $models = Invoke-JsonGet "$ProxyBase/v1/models" @{ Authorization = "Bearer $proxyKey" }
        $modelIds = @($models.data | ForEach-Object { $_.id } | Where-Object { $_ })
        if ($modelIds.Count -eq 0) { throw 'Proxy ответил, но список моделей пуст.' }
        Add-Result 'GigaChat Proxy' $true ("HTTP 200; моделей: {0}; ключ не выводился." -f $modelIds.Count)
    } catch {
        Add-Result 'GigaChat Proxy' $false $_.Exception.Message
    }
}

# Edge: exercise the same allow-listed Bridge tools used by the agent.
if ($SkipEdge) {
    Add-SkipResult 'Edge Default / CDP' 'Пропущено по параметру -SkipEdge.'
} elseif (-not $bridgeToken) {
    Add-Result 'Edge Default / CDP' $false 'Нельзя выполнить проверку без токена Bridge.'
} else {
    try {
        $headers = @{ Authorization = "Bearer $bridgeToken" }
        $opened = Invoke-JsonPost "$BridgeBase/api/agent/tools/execute" $headers @{
            name = 'open_website'
            args = @{ url = $EdgeTestUrl }
        } 110
        $openResult = $opened.result
        if (-not $openResult -or $openResult.success -ne $true) {
            $detail = if ($openResult.message) { $openResult.message } elseif ($openResult.error) { $openResult.error } else { ($openResult | ConvertTo-Json -Compress -Depth 5) }
            throw "Bridge не подтвердил открытие страницы: $detail"
        }

        $read = Invoke-JsonPost "$BridgeBase/api/agent/tools/execute" $headers @{
            name = 'read_browser_page'
            args = @{ site = 'current' }
        } 35
        $page = $read.result
        if (-not $page -or -not $page.title -or -not $page.url -or -not $page.text) {
            throw 'Edge подключён, но чтение активной страницы вернуло неполные данные.'
        }
        if ($page.url -notmatch '^https://example\.com/?(?:$|[#?])' -and $EdgeTestUrl -eq 'https://example.com') {
            throw "Edge открыл неожиданный адрес: $($page.url)"
        }
        $pageTitle = ([string]$page.title -replace '[\r\n]+', ' ').Trim()
        Add-Result 'Edge Default / CDP' $true "Страница открыта и прочитана: '$pageTitle' ($($page.url))."
    } catch {
        Add-Result 'Edge Default / CDP' $false $_.Exception.Message
    }
}

Write-Host ''
$Results | Format-Table -AutoSize -Wrap
Write-Host ''
if ($Failed) {
    Write-Host 'ИТОГ: ОБНАРУЖЕНЫ ПРОБЛЕМЫ. Скопируй таблицу выше целиком.' -ForegroundColor Red
    exit 1
}
if ($SkipEdge) {
    Write-Host 'ИТОГ: ПРОВЕРКИ СЕРВИСОВ ПРОЙДЕНЫ; EDGE ПРОПУЩЕН.' -ForegroundColor Yellow
    Write-Host 'Для полной проверки повтори запуск без -SkipEdge.'
} else {
    Write-Host 'ИТОГ: ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ.' -ForegroundColor Green
}
exit 0

    $line = Get-Content -LiteralPath $File | Where-Object { [regex]::IsMatch([string]$_, $pattern) } | Select-Object -Last 1
    if ($null -eq $line) { return $null }
    $match = [regex]::Match([string]$line, $pattern)
    if (-not $match.Success) { return $null }
    $value = $match.Groups[1].Value.Trim()
    if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) {
        $value = $value.Substring(1, $value.Length - 2)
    }
    return $value
}

function Invoke-JsonGet([string]$Uri, [hashtable]$Headers = @{}, [int]$TimeoutSec = 10) {
    return Invoke-RestMethod -Method Get -Uri $Uri -Headers $Headers -TimeoutSec $TimeoutSec
}

function Invoke-JsonPost([string]$Uri, [hashtable]$Headers, [object]$Body, [int]$TimeoutSec = 110) {
    $json = $Body | ConvertTo-Json -Depth 12 -Compress
    return Invoke-RestMethod -Method Post -Uri $Uri -Headers $Headers -ContentType 'application/json; charset=utf-8' -Body $json -TimeoutSec $TimeoutSec
}

Write-Host ''
Write-Host 'COSMOS ASSISTANT — ЕДИНАЯ ПРОВЕРКА СТЕКА' -ForegroundColor Cyan
Write-Host 'Проверка не останавливает и не перезапускает процессы.' -ForegroundColor DarkGray
Write-Host ''

# Bridge: unauthenticated liveness, then authenticated version/status.
$bridgeTokenPath = Join-Path $env:USERPROFILE '.cosmos-pc-bridge\access-token'
$bridgeToken = $null
try {
    $ping = Invoke-JsonGet "$BridgeBase/api/ping"
    if (-not $ping.ok) { throw 'Bridge /api/ping вернул неожиданный ответ.' }
    Add-Result 'Bridge HTTP' $true 'Порт 47821 отвечает.'
} catch {
    Add-Result 'Bridge HTTP' $false $_.Exception.Message
}

if (Test-Path -LiteralPath $bridgeTokenPath) {
    $bridgeToken = (Get-Content -Raw -LiteralPath $bridgeTokenPath).Trim()
}
if (-not $bridgeToken) {
    Add-Result 'Bridge token' $false "Не найден непустой токен: $bridgeTokenPath"
} else {
    $bridgeHeaders = @{ Authorization = "Bearer $bridgeToken" }
    try {
        $bridgeStatus = Invoke-JsonGet "$BridgeBase/api/status" $bridgeHeaders
        if ($bridgeStatus.version -ne '0.7.13') {
            throw "Обнаружена версия Bridge '$($bridgeStatus.version)', ожидалась 0.7.13."
        }
        Add-Result 'Bridge auth/version' $true "Авторизация работает; версия $($bridgeStatus.version); Node $($bridgeStatus.node)."
    } catch {
        Add-Result 'Bridge auth/version' $false $_.Exception.Message
    }

    try {
        $health = Invoke-JsonGet "$MastraBase/health" $bridgeHeaders
        if ($health.mastra.version -ne '0.1.5') {
            throw "Обнаружена версия Mastra '$($health.mastra.version)', ожидалась 0.1.5."
        }
        if (-not $health.mastra.online) {
            throw 'Mastra health endpoint доступен, но Mastra сообщает offline.'
        }
        Add-Result 'Mastra health/version' $true "Mastra $($health.mastra.version) ONLINE."
    } catch {
        Add-Result 'Mastra health/version' $false $_.Exception.Message
    }
}

# Proxy: load the shared local API key without ever printing it.
$proxyEnv = Join-Path $Root 'gpt2giga-proxy\.env'
$proxyKey = Read-EnvValue $proxyEnv 'GPT2GIGA_API_KEY'
if (-not $proxyKey -or $proxyKey -match 'replace-with|your-|placeholder') {
    Add-Result 'GigaChat Proxy' $false "GPT2GIGA_API_KEY не найден или не заполнен в $proxyEnv"
} else {
    try {
        $models = Invoke-JsonGet "$ProxyBase/v1/models" @{ Authorization = "Bearer $proxyKey" }
        $modelIds = @($models.data | ForEach-Object { $_.id } | Where-Object { $_ })
        if ($modelIds.Count -eq 0) { throw 'Proxy ответил, но список моделей пуст.' }
        Add-Result 'GigaChat Proxy' $true ("HTTP 200; моделей: {0}; ключ не выводился." -f $modelIds.Count)
    } catch {
        Add-Result 'GigaChat Proxy' $false $_.Exception.Message
    }
}

# Edge: exercise the same allow-listed Bridge tools used by the agent.
if ($SkipEdge) {
    Add-Result 'Edge Default / CDP' $true 'Пропущено по параметру -SkipEdge.'
} elseif (-not $bridgeToken) {
    Add-Result 'Edge Default / CDP' $false 'Нельзя выполнить проверку без токена Bridge.'
} else {
    try {
        $headers = @{ Authorization = "Bearer $bridgeToken" }
        $opened = Invoke-JsonPost "$BridgeBase/api/agent/tools/execute" $headers @{
            name = 'open_website'
            args = @{ url = $EdgeTestUrl }
        } 110
        $openResult = $opened.result
        if (-not $openResult -or $openResult.success -ne $true) {
            $detail = if ($openResult.message) { $openResult.message } elseif ($openResult.error) { $openResult.error } else { ($openResult | ConvertTo-Json -Compress -Depth 5) }
            throw "Bridge не подтвердил открытие страницы: $detail"
        }

        $read = Invoke-JsonPost "$BridgeBase/api/agent/tools/execute" $headers @{
            name = 'read_browser_page'
            args = @{ site = 'current' }
        } 35
        $page = $read.result
        if (-not $page -or -not $page.title -or -not $page.url -or -not $page.text) {
            throw 'Edge подключён, но чтение активной страницы вернуло неполные данные.'
        }
        if ($page.url -notmatch '^https://example\.com/?(?:$|[#?])' -and $EdgeTestUrl -eq 'https://example.com') {
            throw "Edge открыл неожиданный адрес: $($page.url)"
        }
        $pageTitle = ([string]$page.title -replace '[\r\n]+', ' ').Trim()
        Add-Result 'Edge Default / CDP' $true "Страница открыта и прочитана: '$pageTitle' ($($page.url))."
    } catch {
        Add-Result 'Edge Default / CDP' $false $_.Exception.Message
    }
}

Write-Host ''
$Results | Format-Table -AutoSize -Wrap
Write-Host ''
if ($Failed) {
    Write-Host 'ИТОГ: ОБНАРУЖЕНЫ ПРОБЛЕМЫ. Скопируй таблицу выше целиком.' -ForegroundColor Red
    exit 1
}
Write-Host 'ИТОГ: ВСЕ ВЫБРАННЫЕ ПРОВЕРКИ ПРОЙДЕНЫ.' -ForegroundColor Green
if ($SkipEdge) {
    Write-Host 'Edge не проверялся: повтори запуск без -SkipEdge для полного теста.' -ForegroundColor Yellow
}
exit 0
