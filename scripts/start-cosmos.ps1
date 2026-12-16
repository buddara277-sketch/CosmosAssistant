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
function Get-InstalledGpt2Giga([string]$Python){
  try {
    $probe="import importlib.metadata as m; print(next((d.version for d in m.distributions() if (d.metadata.get('Name') or '').lower() == 'gpt2giga'),''))"
    $value=& $Python -c $probe 2>$null
    if($LASTEXITCODE -ne 0){return ''}
    return (($value|Select-Object -Last 1) -as [string]).Trim()
  } catch { return '' }
}
function Wait-Port([int]$Port,[string]$Name){for($i=0;$i -lt 25;$i++){if(Test-Port $Port){Write-Host "  $($Name): порт $Port отвечает" -ForegroundColor Green;return $true};Start-Sleep -Seconds 1};Write-Host "  $($Name): порт $Port не открылся" -ForegroundColor Red;return $false}
function Start-LocalProcess([string]$Name,[string]$File,[string[]]$Arguments,[string]$WorkingDirectory){
  $out=Join-Path $LogDir "$Name.out.log";$err=Join-Path $LogDir "$Name.err.log"
  # The Proxy CLI calls load_dotenv(env_path) without override=True. Every inherited
  # GIGACHAT_* / GPT2GIGA_* variable therefore wins over the service .env file.
  # Launch Proxy with those inherited settings removed, then restore the Launcher.
  $isolated=@{}
  if($Name -eq 'proxy'){
    foreach($entry in [Environment]::GetEnvironmentVariables('Process').GetEnumerator()){
      if($entry.Key -match '^(GIGACHAT_|GPT2GIGA_)'){
        $isolated[$entry.Key]=[string]$entry.Value
      }
    }
  } elseif($Name -eq 'mastra') {
    $inheritedApiKey=[Environment]::GetEnvironmentVariable('GPT2GIGA_API_KEY','Process')
    if(-not [string]::IsNullOrEmpty($inheritedApiKey)){$isolated['GPT2GIGA_API_KEY']=$inheritedApiKey}
  }
  if($isolated.Count -gt 0){Write-Host "  Изолированы унаследованные настройки API для $Name; используются значения из .env." -ForegroundColor Yellow}
  try {
    foreach($key in $isolated.Keys){[Environment]::SetEnvironmentVariable($key,$null,'Process')}
    if($Arguments -and $Arguments.Count -gt 0){$p=Start-Process -FilePath $File -ArgumentList $Arguments -WorkingDirectory $WorkingDirectory -RedirectStandardOutput $out -RedirectStandardError $err -WindowStyle Hidden -PassThru}
    else{$p=Start-Process -FilePath $File -WorkingDirectory $WorkingDirectory -RedirectStandardOutput $out -RedirectStandardError $err -WindowStyle Hidden -PassThru}
  } finally {
    foreach($key in $isolated.Keys){[Environment]::SetEnvironmentVariable($key,$isolated[$key],'Process')}
  }
  $script:Started += [pscustomobject]@{name=$Name;pid=$p.Id;startedAt=(Get-Date).ToString('o')}
  $script:Started|ConvertTo-Json|Set-Content -LiteralPath $ProcessFile -Encoding UTF8
  Write-Host "  Запущен $Name (PID $($p.Id))"
}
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
  Write-Host "Устанавливаю gpt2giga==0.3.3a1 (обновление изолированного Proxy; /v1 остаётся доступен)..." -ForegroundColor Yellow
  & $pythonOffice -m pip install --disable-pip-version-check --upgrade -r $proxyRequirements
  if($LASTEXITCODE -ne 0){Fail 'Не удалось установить gpt2giga==0.3.3a1. Проверь доступ к PyPI; подробности выше.'}
  $installedGpt2Giga=Get-InstalledGpt2Giga $pythonOffice
  if($installedGpt2Giga -ne '0.3.3a1'){Fail "Ожидалась gpt2giga 0.3.3a1, установлена: $installedGpt2Giga"}
}
# Run native Python commands without allowing stderr to become a terminating
# PowerShell error. Preserve the real exit code and stderr text for diagnostics.
function Invoke-PythonCapture([string[]]$Arguments){
  $savedErrorActionPreference=$ErrorActionPreference
  $hasNativePreference=Test-Path variable:PSNativeCommandUseErrorActionPreference
  if($hasNativePreference){$savedNativePreference=$PSNativeCommandUseErrorActionPreference;$PSNativeCommandUseErrorActionPreference=$false}
  try{
    $ErrorActionPreference='Continue'
    $output=& $pythonOffice @Arguments 2>&1 | Out-String
    $exitCode=$LASTEXITCODE
    return [pscustomobject]@{Output=$output;ExitCode=$exitCode}
  }finally{
    $ErrorActionPreference=$savedErrorActionPreference
    if($hasNativePreference){$PSNativeCommandUseErrorActionPreference=$savedNativePreference}
  }
}
$officeProbe=Invoke-PythonCapture -Arguments @('-c','import docx, openpyxl')
if($officeProbe.ExitCode -ne 0){
  Write-Host 'Устанавливаю модули DOCX/XLSX в окружение Cosmos...' -ForegroundColor Yellow
  $officeInstall=Invoke-PythonCapture -Arguments @('-m','pip','install','--disable-pip-version-check','-r',$officeRequirements)
  if($officeInstall.ExitCode -ne 0){
    if($officeInstall.Output){Write-Host $officeInstall.Output}
    Fail 'Не удалось установить python-docx/openpyxl. Проверь доступ к PyPI и повтори запуск.'
  }
  $officeVerify=Invoke-PythonCapture -Arguments @('-c','import docx, openpyxl')
  if($officeVerify.ExitCode -ne 0){
    if($officeVerify.Output){Write-Host $officeVerify.Output}
    Fail 'python-docx/openpyxl установлены, но не проходят проверку импорта. Проверь .venv-gpt2giga.'
  }
}
if(-not(Test-Path (Join-Path $MastraDir 'node_modules\@mastra\core'))){Fail 'Нет зависимостей Mastra. Сначала выполни supply-chain preflight и npm install --ignore-scripts в cosmos-mastra-bridge-integration.'}
$ProxyEnv=Join-Path $ProxyDir '.env';$MastraEnv=Join-Path $MastraDir '.env'
foreach($pair in @(@($ProxyEnv,(Join-Path $ProxyDir '.env.example')),@($MastraEnv,(Join-Path $MastraDir '.env.example')))){if(-not(Test-Path $pair[0])){Copy-Item $pair[1] $pair[0];Write-Host "Создан шаблон $($pair[0])" -ForegroundColor Yellow}}
if(-not (Read-EnvValue $ProxyEnv 'GIGACHAT_MODEL')){Add-Content -LiteralPath $ProxyEnv -Value "`nGIGACHAT_MODEL=GigaChat-3-Ultra" -Encoding UTF8;Write-Host 'Добавлена настройка GIGACHAT_MODEL=GigaChat-3-Ultra для native image tools.' -ForegroundColor Yellow}
if(-not (Read-EnvValue $ProxyEnv 'GIGACHAT_ASYNC_BACKEND')){Add-Content -LiteralPath $ProxyEnv -Value "`nGIGACHAT_ASYNC_BACKEND=aiohttp" -Encoding UTF8;Write-Host 'Добавлен совместимый транспорт GigaChat: GIGACHAT_ASYNC_BACKEND=aiohttp (TLS verification остаётся включённой).' -ForegroundColor Yellow}
$pk=Read-EnvValue $ProxyEnv 'GPT2GIGA_API_KEY';$mk=Read-EnvValue $MastraEnv 'GPT2GIGA_API_KEY';$gc=Read-EnvValue $ProxyEnv 'GIGACHAT_CREDENTIALS'
if(-not $pk -or $pk -match 'replace-with|your-|placeholder'){Fail "Заполни GPT2GIGA_API_KEY в $ProxyEnv."}
if(-not $gc -or $gc -match 'replace-with|your-|placeholder'){Fail "Заполни GIGACHAT_CREDENTIALS в $ProxyEnv."}
if(-not $mk -or $mk -match 'replace-with|your-|placeholder'){Fail "Заполни GPT2GIGA_API_KEY в $MastraEnv."}
if($pk -cne $mk){Fail 'GPT2GIGA_API_KEY в двух .env-файлах не совпадают. Значения не выводятся.'}
$script:Started=@()
if(-not(Test-Port 47821)){Start-LocalProcess 'bridge' (Get-Command node).Source @('--use-system-ca','server.js') $BridgeDir}
if(-not(Wait-Port 47821 'Windows Bridge')){Fail 'Bridge не запустился. См. launcher-logs\bridge.err.log.'}
if(-not(Test-Port 8090)){Start-LocalProcess 'proxy' $pythonExe @('--env-path','.env') $ProxyDir}
if(-not(Wait-Port 8090 'GigaChat Proxy')){Fail 'Proxy не запустился. Проверь credentials и launcher-logs\proxy.err.log.'}
$tokenPath=Join-Path $env:USERPROFILE '.cosmos-pc-bridge\access-token';for($i=0;$i -lt 10 -and -not(Test-Path $tokenPath);$i++){Start-Sleep -Milliseconds 500}
if(-not(Test-Path $tokenPath)){Fail "Не найден токен Bridge: $tokenPath"};$token=(Get-Content -Raw -LiteralPath $tokenPath).Trim();if(-not $token){Fail 'Файл токена Bridge пуст.'}
if(-not(Test-Port 8091)){Start-LocalProcess 'mastra' (Get-Command node).Source @('--env-file=.env','scripts/mastra-http.mjs') $MastraDir}
if(-not(Wait-Port 8091 'Mastra API')){Fail 'Mastra не запустился. См. launcher-logs\mastra.err.log.'}
$headers=@{Authorization="Bearer $token"};$health=$null
for($i=0;$i -lt 15;$i++){try{$health=Invoke-RestMethod -Uri 'http://127.0.0.1:8091/health' -Headers $headers -TimeoutSec 4;break}catch{Start-Sleep -Seconds 1}}
if(-not $health){Fail 'Mastra API не прошёл авторизованную проверку /health.'}
if($health.bridge.version -ne '0.7.13'){Fail "На порту 47821 обнаружен Bridge версии '$($health.bridge.version)', ожидалась 0.7.13. Останови старый процесс и запусти этот комплект заново."}
if($health.mastra.version -ne '0.1.3'){Fail "На порту 8091 обнаружен Mastra версии '$($health.mastra.version)', ожидалась 0.1.3. Останови старый процесс и запусти этот комплект заново."}
$bo=[bool]$health.bridge.online;$po=[bool]$health.proxy.online
Write-Host '';Write-Host 'Проверка соединений:' -ForegroundColor Cyan
Write-Host "  Bridge: $(if($bo){'ONLINE'}else{'OFFLINE'})";Write-Host "  Proxy:  $(if($po){'ONLINE'}else{'OFFLINE'})";Write-Host "  Mastra: $(if($health.mastra.online){'ONLINE'}else{'OFFLINE'})"
if(-not $po -and $health.proxy.detail){Write-Host "  Причина Proxy: $($health.proxy.detail)" -ForegroundColor Yellow}
if($script:Started.Count){$script:Started|ConvertTo-Json|Set-Content -LiteralPath $ProcessFile -Encoding UTF8}
if(-not $bo -or -not $po){Write-Host "Сервисы запущены, но цепочка не готова. Журналы: $LogDir" -ForegroundColor Yellow;exit 2}
Write-Host 'Все три компонента отвечают. UI: http://127.0.0.1:47821' -ForegroundColor Green
if(-not $NoBrowser){Start-Process 'http://127.0.0.1:47821'}
