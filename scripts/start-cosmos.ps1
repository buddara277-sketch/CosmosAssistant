[CmdletBinding()]
param([switch]$NoBrowser)
$ErrorActionPreference='Stop'
$Root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$BridgeDir=Join-Path $Root 'windows-bridge';$ProxyDir=Join-Path $Root 'gpt2giga-proxy';$MastraDir=Join-Path $Root 'cosmos-mastra-bridge-integration'
$Workspace=Join-Path $MastraDir 'workspace';$LogDir=Join-Path $Workspace 'launcher-logs';$ProcessFile=Join-Path $Workspace 'launcher-processes.json'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
function Fail([string]$Message){Write-Host '';Write-Host ('ОШИБКА: '+$Message) -ForegroundColor Red;exit 1}
function Test-Port([int]$Port){$c=[System.Net.Sockets.TcpClient]::new();try{$t=$c.ConnectAsync('127.0.0.1',$Port);return $t.Wait(700) -and $c.Connected}catch{return $false}finally{$c.Dispose()}}
function Read-EnvValue([string]$File,[string]$Name){if(-not(Test-Path $File)){return $null};$line=Get-Content -LiteralPath $File|Where-Object{$_ -match "^\s*$([regex]::Escape($Name))\s*="}|Select-Object -Last 1;if(-not $line){return $null};return (($line -replace "^\s*$([regex]::Escape($Name))\s*=",'').Trim().Trim('"').Trim("'"))}
function Stop-LocalGpt2Giga([string]$Executable){
  $expected=[IO.Path]::GetFullPath($Executable)
  $processes=@(Get-CimInstance Win32_Process -Filter "Name = 'gpt2giga.exe'" -ErrorAction SilentlyContinue)
  foreach($process in $processes){
    if(-not $process.ExecutablePath){continue}
    try{$actual=[IO.Path]::GetFullPath([string]$process.ExecutablePath)}catch{continue}
    if($actual -ine $expected){continue}
    Write-Host "  Останавливаю предыдущий Cosmos GigaChat Proxy (PID $($process.ProcessId)) перед обновлением..." -ForegroundColor Yellow
    Stop-Process -Id ([int]$process.ProcessId) -Force -ErrorAction Stop
    for($i=0;$i -lt 20;$i++){
      $stillRunning=Get-Process -Id ([int]$process.ProcessId) -ErrorAction SilentlyContinue
      if(-not $stillRunning){break}
      Start-Sleep -Milliseconds 250
    }
    if(Get-Process -Id ([int]$process.ProcessId) -ErrorAction SilentlyContinue){
      Fail "Не удалось остановить предыдущий GigaChat Proxy (PID $($process.ProcessId)). Закрой только старое окно Cosmos и повтори запуск."
    }
  }
}
function Get-InstalledGpt2Giga([string]$Python){
  try {
    $probe="import importlib.metadata as m; print(next((d.version for d in m.distributions() if (d.metadata.get('Name') or '').lower() == 'gpt2giga'),''))"
    $value=& $Python -c $probe 2>$null
    if($LASTEXITCODE -ne 0){return ''}
    return (($value|Select-Object -Last 1) -as [string]).Trim()
  } catch { return '' }
}
function Wait-Port([int]$Port,[string]$Name){for($i=0;$i -lt 25;$i++){if(Test-Port $Port){Write-Host "  $($Name): порт $Port отвечает" -ForegroundColor Green;return $true};Start-Sleep -Seconds 1};Write-Host "  $($Name): порт $Port не открылся" -ForegroundColor Red;return $false}
function Get-PortOwnerPid([int]$Port){
  try {
    $connection=Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop | Select-Object -First 1
    if($connection){return [int]$connection.OwningProcess}
  } catch {}
  $line=netstat -ano -p tcp | Where-Object { $_ -match (":$Port\s+.*LISTENING\s+\d+$") } | Select-Object -First 1
  if($line){$parts=($line.Trim() -split '\s+');return [int]$parts[-1]}
  return $null
}
function Stop-ManagedNodeOnPort([int]$Port,[string]$Name,[string]$ExpectedMarker){
  if(-not(Test-Port $Port)){return}
  $owner=Get-PortOwnerPid $Port
  if(-not $owner){Fail "Порт $Port занят, но PID процесса определить не удалось. Не останавливаю неизвестный процесс."}
  $managed=$false
  if(Test-Path -LiteralPath $ProcessFile){
    try {
      $records=@(Get-Content -Raw -LiteralPath $ProcessFile | ConvertFrom-Json)
      $managed=@($records | Where-Object { $_.name -eq $Name -and [int]$_.pid -eq $owner }).Count -gt 0
    } catch {}
  }
  $process=Get-CimInstance Win32_Process -Filter "ProcessId = $owner" -ErrorAction SilentlyContinue
  $commandLine=[string]$process.CommandLine
  $marker=[string]$ExpectedMarker
  $isThisCosmos=$process -and $process.Name -eq 'node.exe' -and $marker -and $commandLine.IndexOf($marker,[StringComparison]::OrdinalIgnoreCase) -ge 0
  if(-not $isThisCosmos){
    Fail "Порт $Port занят посторонним процессом PID $owner. Его не останавливаю. Командная строка не совпадает с точным путём Cosmos $Name."
  }
  Stop-Process -Id $owner -Force
  for($i=0;$i -lt 15 -and (Test-Port $Port);$i++){Start-Sleep -Milliseconds 500}
  if(Test-Port $Port){Fail "Не удалось освободить порт $Port после остановки старого процесса Cosmos $Name."}
  Write-Host "  Остановлен устаревший Cosmos $Name (PID $owner)" -ForegroundColor Yellow
}
function Start-LocalProcess([string]$Name,[string]$File,[string[]]$Arguments,[string]$WorkingDirectory){$out=Join-Path $LogDir "$Name.out.log";$err=Join-Path $LogDir "$Name.err.log";if($Arguments -and $Arguments.Count -gt 0){$p=Start-Process -FilePath $File -ArgumentList $Arguments -WorkingDirectory $WorkingDirectory -RedirectStandardOutput $out -RedirectStandardError $err -WindowStyle Hidden -PassThru}else{$p=Start-Process -FilePath $File -WorkingDirectory $WorkingDirectory -RedirectStandardOutput $out -RedirectStandardError $err -WindowStyle Hidden -PassThru};$script:Started += [pscustomobject]@{name=$Name;pid=$p.Id;startedAt=(Get-Date).ToString('o')};$script:Started|ConvertTo-Json|Set-Content -LiteralPath $ProcessFile -Encoding UTF8;Write-Host "  Запущен $Name (PID $($p.Id))"}
Write-Host '';Write-Host 'COSMOS ASSISTANT — запуск полного стека' -ForegroundColor Cyan
if(-not(Get-Command node -ErrorAction SilentlyContinue)){Fail 'Node.js не найден в PATH.'}
if(-not(Get-Command npm -ErrorAction SilentlyContinue)){Fail 'npm не найден в PATH.'}
$nv=(& node --version).Trim().TrimStart('v');if([version]$nv -lt [version]'22.12.0'){Fail 'Требуется Node.js >= 22.12.0.'}
$venvDir=Join-Path $Root '.venv-gpt2giga'
$pythonExe=Join-Path $venvDir 'Scripts\gpt2giga.exe'
$pythonOffice=Join-Path $venvDir 'Scripts\python.exe'
$proxyRequirements=Join-Path $ProxyDir 'requirements.txt'
$officeRequirements=Join-Path $BridgeDir 'requirements-office.txt'
if(-not(Test-Path $proxyRequirements)){Fail 'Не найден gpt2giga-proxy\requirements.txt.'}
if(-not(Test-Path $officeRequirements)){Fail 'Не найден windows-bridge\requirements-office.txt.'}
if(-not(Test-Path $pythonOffice)){
  $pythonCommand=Get-Command py -ErrorAction SilentlyContinue
  if($pythonCommand){$pythonArgs=@('-3','-m','venv',$venvDir);& $pythonCommand.Source @pythonArgs}
  else{$pythonCommand=Get-Command python -ErrorAction SilentlyContinue;if(-not $pythonCommand){Fail 'Python 3 не найден. Установи Python 3 и включи его в PATH.'};& $pythonCommand.Source -m venv $venvDir}
  if($LASTEXITCODE -ne 0 -or -not(Test-Path $pythonOffice)){Fail 'Не удалось создать .venv-gpt2giga. Проверь установку Python и права на папку проекта.'}
}
$installedGpt2Giga=Get-InstalledGpt2Giga $pythonOffice
if($installedGpt2Giga -ne '0.3.3a1'){
  Stop-LocalGpt2Giga $pythonExe
  Write-Host "Устанавливаю gpt2giga==0.3.3a1 (обновление изолированного Proxy; /v1 остаётся доступен)..." -ForegroundColor Yellow
  & $pythonOffice -m pip install --disable-pip-version-check --upgrade -r $proxyRequirements
  if($LASTEXITCODE -ne 0){Fail 'Не удалось установить gpt2giga==0.3.3a1. Проверь доступ к PyPI; подробности выше.'}
  $installedGpt2Giga=Get-InstalledGpt2Giga $pythonOffice
  if($installedGpt2Giga -ne '0.3.3a1'){Fail "Ожидалась gpt2giga 0.3.3a1, установлена: $installedGpt2Giga"}
}
# Merge native stderr into the success stream. With ErrorActionPreference=Stop,
# PowerShell 7 can otherwise terminate on a Python traceback before checking LASTEXITCODE.
$officeProbeOutput = & $pythonOffice -c 'import docx, openpyxl' 2>&1 | Out-String
$officeProbeExit = $LASTEXITCODE
if($officeProbeExit -ne 0){
  Write-Host 'Устанавливаю модули DOCX/XLSX в окружение Cosmos...' -ForegroundColor Yellow
  $officeInstallOutput = & $pythonOffice -m pip install --disable-pip-version-check -r $officeRequirements 2>&1 | Out-String
  $officeInstallExit = $LASTEXITCODE
  if($officeInstallExit -ne 0){
    if($officeInstallOutput){Write-Host $officeInstallOutput}
    Fail 'Не удалось установить python-docx/openpyxl. Проверь доступ к PyPI и повтори запуск.'
  }
  $officeVerifyOutput = & $pythonOffice -c 'import docx, openpyxl' 2>&1 | Out-String
  $officeVerifyExit = $LASTEXITCODE
  if($officeVerifyExit -ne 0){
    if($officeVerifyOutput){Write-Host $officeVerifyOutput}
    Fail 'python-docx/openpyxl установлены, но не проходят проверку импорта. Проверь .venv-gpt2giga.'
  }
}
if(-not(Test-Path (Join-Path $MastraDir 'node_modules\@mastra\core'))){Fail 'Нет зависимостей Mastra. Сначала выполни supply-chain preflight и npm install --ignore-scripts в cosmos-mastra-bridge-integration.'}
$ProxyEnv=Join-Path $ProxyDir '.env';$MastraEnv=Join-Path $MastraDir '.env'
foreach($pair in @(@($ProxyEnv,(Join-Path $ProxyDir '.env.example')),@($MastraEnv,(Join-Path $MastraDir '.env.example')))){if(-not(Test-Path $pair[0])){Copy-Item $pair[1] $pair[0];Write-Host "Создан шаблон $($pair[0])" -ForegroundColor Yellow}}
if(-not (Read-EnvValue $ProxyEnv 'GIGACHAT_MODEL')){Add-Content -LiteralPath $ProxyEnv -Value "`nGIGACHAT_MODEL=GigaChat-3-Ultra" -Encoding UTF8;Write-Host 'Добавлена настройка GIGACHAT_MODEL=GigaChat-3-Ultra для native image tools.' -ForegroundColor Yellow}
$pk=Read-EnvValue $ProxyEnv 'GPT2GIGA_API_KEY';$mk=Read-EnvValue $MastraEnv 'GPT2GIGA_API_KEY';$gc=Read-EnvValue $ProxyEnv 'GIGACHAT_CREDENTIALS'
if(-not $pk -or $pk -match 'replace-with|your-|placeholder'){Fail "Заполни GPT2GIGA_API_KEY в $ProxyEnv."}
if(-not $gc -or $gc -match 'replace-with|your-|placeholder'){Fail "Заполни GIGACHAT_CREDENTIALS в $ProxyEnv."}
if(-not $mk -or $mk -match 'replace-with|your-|placeholder'){Fail "Заполни GPT2GIGA_API_KEY в $MastraEnv."}
if($pk -cne $mk){Fail 'GPT2GIGA_API_KEY в двух .env-файлах не совпадают. Значения не выводятся.'}
$script:Started=@()
# Replace only Bridge/Mastra processes recorded by this launcher; never kill an unknown process.
Stop-ManagedNodeOnPort 47821 'bridge' (Join-Path $BridgeDir 'server.js')
Stop-ManagedNodeOnPort 8091 'mastra' (Join-Path $MastraDir 'scripts/mastra-http.mjs')
if(-not(Test-Port 47821)){Start-LocalProcess 'bridge' (Get-Command node).Source @('--use-system-ca','server.js') $BridgeDir}
if(-not(Wait-Port 47821 'Windows Bridge')){Fail 'Bridge не запустился. См. launcher-logs\bridge.err.log.'}
if(-not(Test-Port 8090)){Start-LocalProcess 'proxy' $pythonExe @() $ProxyDir}
if(-not(Wait-Port 8090 'GigaChat Proxy')){Fail 'Proxy не запустился. Проверь credentials и launcher-logs\proxy.err.log.'}
$tokenPath=Join-Path $env:USERPROFILE '.cosmos-pc-bridge\access-token';for($i=0;$i -lt 10 -and -not(Test-Path $tokenPath);$i++){Start-Sleep -Milliseconds 500}
if(-not(Test-Path $tokenPath)){Fail "Не найден токен Bridge: $tokenPath"};$token=(Get-Content -Raw -LiteralPath $tokenPath).Trim();if(-not $token){Fail 'Файл токена Bridge пуст.'}
if(-not(Test-Port 8091)){Start-LocalProcess 'mastra' (Get-Command node).Source @('--env-file=.env','scripts/mastra-http.mjs') $MastraDir}
if(-not(Wait-Port 8091 'Mastra API')){Fail 'Mastra не запустился. См. launcher-logs\mastra.err.log.'}
$headers=@{Authorization="Bearer $token"};$health=$null
for($i=0;$i -lt 15;$i++){try{$health=Invoke-RestMethod -Uri 'http://127.0.0.1:8091/health' -Headers $headers -TimeoutSec 4;break}catch{Start-Sleep -Seconds 1}}
if(-not $health){Fail 'Mastra API не прошёл авторизованную проверку /health.'}
$bridgeStatus=Invoke-RestMethod -Uri 'http://127.0.0.1:47821/api/status' -Headers $headers -TimeoutSec 5
if($bridgeStatus.version -ne '0.7.13' -or $bridgeStatus.access -ne 'desktop-workspace' -or -not $bridgeStatus.workspaceRoots){Fail 'Bridge не подтвердил режим полного рабочего стола. Запусти обновлённый комплект CosmosAssistant.'}
$desktopRoot=[string]$bridgeStatus.workspaceRoots[0]
if([IO.Path]::GetFileName($desktopRoot) -notin @('Desktop','Рабочий стол')){Fail "Bridge не определил корень рабочего стола Windows. Найден первый рабочий каталог: $desktopRoot"}
if($health.bridge.version -ne '0.7.13'){Fail "На порту 47821 обнаружен Bridge версии '$($health.bridge.version)', ожидалась 0.7.13. Проверь обновлённый Bridge."}
if($health.mastra.version -ne '0.1.4'){Fail "На порту 8091 обнаружен Mastra версии '$($health.mastra.version)', ожидалась 0.1.4. Проверь запуск обновлённого комплекта."}
$bo=[bool]$health.bridge.online;$po=[bool]$health.proxy.online
Write-Host '';Write-Host 'Проверка соединений:' -ForegroundColor Cyan
Write-Host "  Bridge: $(if($bo){'ONLINE'}else{'OFFLINE'})";Write-Host "  Proxy:  $(if($po){'ONLINE'}else{'OFFLINE'})";Write-Host "  Mastra: $(if($health.mastra.online){'ONLINE'}else{'OFFLINE'})"
if($script:Started.Count){$script:Started|ConvertTo-Json|Set-Content -LiteralPath $ProcessFile -Encoding UTF8}
if(-not $bo -or -not $po){Write-Host "Сервисы запущены, но цепочка не готова. Журналы: $LogDir" -ForegroundColor Yellow;exit 2}
Write-Host 'Все три компонента отвечают. UI: http://127.0.0.1:47821' -ForegroundColor Green
if(-not $NoBrowser){Start-Process 'http://127.0.0.1:47821'}
