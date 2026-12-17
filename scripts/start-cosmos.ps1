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
  $processes=@(Get-CimInstance Win32_Process -Filter "Name = 'python.exe'" -ErrorAction SilentlyContinue)
  foreach($process in $processes){
    # gpt2giga.exe is launched through the venv's python.exe. Windows reports
    # the global Python executable in ExecutablePath, so identify the process
    # by the exact venv entry-point path present in its command line.
    if(-not $process.CommandLine){continue}
    if(([string]$process.CommandLine).IndexOf($expected,[StringComparison]::OrdinalIgnoreCase) -lt 0){continue}
    Write-Host "Останавливаю старый Cosmos GigaChat Proxy (PID $($process.ProcessId)) для обновления..." -ForegroundColor Yellow
    Stop-Process -Id ([int]$process.ProcessId) -Force -ErrorAction Stop
    for($i=0;$i -lt 20;$i++){if(-not(Get-Process -Id ([int]$process.ProcessId) -ErrorAction SilentlyContinue)){break};Start-Sleep -Milliseconds 250}
    if(Get-Process -Id ([int]$process.ProcessId) -ErrorAction SilentlyContinue){Fail "Не удалось остановить старый GigaChat Proxy (PID $($process.ProcessId))."}
  }
}
function Get-InstalledGpt2Giga([string]$Python){
  try{$probe="import importlib.metadata as m; print(next((d.version for d in m.distributions() if (d.metadata.get('Name') or '').lower() == 'gpt2giga'),''))";$value=& $Python -c $probe 2>$null;if($LASTEXITCODE -ne 0){return ''};return (($value|Select-Object -Last 1) -as [string]).Trim()}catch{return ''}
}
function Wait-Port([int]$Port,[string]$Name){for($i=0;$i -lt 25;$i++){if(Test-Port $Port){Write-Host "  $($Name): порт $Port отвечает" -ForegroundColor Green;return $true};Start-Sleep -Seconds 1};Write-Host "  $($Name): порт $Port не открылся" -ForegroundColor Red;return $false}

function Save-LauncherProcesses {
  @($script:ManagedProcesses) | ConvertTo-Json | Set-Content -LiteralPath $ProcessFile -Encoding UTF8
}
function Get-PortListenerPids([int]$Port) {
  try {
    return @((Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop |
      Select-Object -ExpandProperty OwningProcess -Unique) | ForEach-Object { [int]$_ })
  } catch {
    if(Test-Port $Port){ Fail "Порт $Port занят, но Windows не смогла определить PID слушателя. Ничего не остановлено." }
    return @()
  }
}
function Stop-ManagedPortProcess([string]$Name,[int]$Port,[string]$ExpectedExecutable) {
  $script:OwnershipDiagnostic=$null
  $pids=@(Get-PortListenerPids $Port)
  if($pids.Count -eq 0){
    $script:ManagedProcesses=@($script:ManagedProcesses | Where-Object { $_.name -ne $Name })
    Save-LauncherProcesses
    return
  }
  if($pids.Count -ne 1){ Fail "Порт $Port занят несколькими процессами ($($pids -join ', ')). Автоматическая остановка отменена." }
  $pidToStop=[int]$pids[0]
  # Request only the fields needed for ownership verification. Some CIM
  # providers return a partial object when the default property set is used.
  $process=Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $pidToStop" -Property ProcessId,Name,CommandLine -ErrorAction SilentlyContinue
  if(-not $process){ Fail "Не удалось проверить процесс PID $pidToStop на порту $Port. Он не будет остановлен." }
  $processCommandLine=[string]$process.PSObject.Properties['CommandLine'].Value
  if([string]::IsNullOrWhiteSpace($processCommandLine)){
    # Retry with an explicit WQL projection before refusing to identify the process.
    $process=Get-CimInstance -Query "SELECT ProcessId, Name, CommandLine FROM Win32_Process WHERE ProcessId = $pidToStop" -ErrorAction SilentlyContinue
    if($process){$processCommandLine=[string]$process.PSObject.Properties['CommandLine'].Value}
  }
  $verified=$false
  $expectedEntry=''
  $expectedPython=''
  $entryMatch=$false
  $pythonMatch=$false
  $verificationError=''
  if($ExpectedExecutable){
    # The proxy entry point is a .exe script launched by the venv Python.
    # Win32_Process.ExecutablePath therefore points to python.exe, not
    # gpt2giga.exe; require the exact project entry-point path in CommandLine.
    if($process.Name -ieq 'python.exe' -and -not [string]::IsNullOrWhiteSpace($processCommandLine)){
      try{
        # The venv launcher may appear in the command line as either the
        # gpt2giga console entry point or its Python interpreter. Accept
        # either exact path, but never a global Python process.
        $expectedEntry=[IO.Path]::GetFullPath($ExpectedExecutable)
        $scriptsDir=[IO.Path]::GetDirectoryName($expectedEntry)
        $expectedPython=[IO.Path]::GetFullPath((Join-Path $scriptsDir 'python.exe'))
        $commandLine=$processCommandLine
        $entryMatch=($commandLine.IndexOf($expectedEntry,[StringComparison]::OrdinalIgnoreCase) -ge 0)
        $pythonMatch=($commandLine.IndexOf($expectedPython,[StringComparison]::OrdinalIgnoreCase) -ge 0)
        $verified=($entryMatch -or $pythonMatch)
      }catch{
        $verified=$false
        $verificationError=$_.Exception.Message
      }
    }
  } else {
    $record=@($script:ManagedProcesses | Where-Object { $_.name -eq $Name -and [int]$_.pid -eq $pidToStop } | Select-Object -First 1)
    $processCommandLine=[string]$process.PSObject.Properties['CommandLine'].Value
    $processCreated=$process.PSObject.Properties['CreationDate'].Value
    if([string]::IsNullOrWhiteSpace($processCommandLine) -or -not $processCreated){
      # Explicit WQL projection avoids partial default CIM property sets on some Windows installations.
      $process=Get-CimInstance -Query "SELECT ProcessId, Name, CommandLine, CreationDate FROM Win32_Process WHERE ProcessId = $pidToStop" -ErrorAction SilentlyContinue
      if($process){
        $processCommandLine=[string]$process.PSObject.Properties['CommandLine'].Value
        $processCreated=$process.PSObject.Properties['CreationDate'].Value
      }
    }
    $argsMatch=$false
    if($process.Name -ieq 'node.exe' -and -not [string]::IsNullOrWhiteSpace($processCommandLine)){
      if($Name -eq 'bridge'){$argsMatch=($processCommandLine -match '(?i)--use-system-ca' -and $processCommandLine -match '(?i)(^|[\\/\s])server\.js(?:\s|$)')}
      if($Name -eq 'mastra'){$argsMatch=($processCommandLine -match '(?i)--env-file[=\s]+\.env' -and $processCommandLine -match '(?i)scripts[\\/]mastra-http\.mjs')}
    }
    $recorded=[DateTimeOffset]::MinValue
    $parsed=$false
    if($record.Count -eq 1){$parsed=[DateTimeOffset]::TryParse([string]$record[0].startedAt,[ref]$recorded)}
    $timeDeltaSeconds=$null
    if($parsed -and $processCreated){
      $createdOffset=[DateTimeOffset]$processCreated
      $timeDeltaSeconds=[Math]::Abs(($createdOffset-$recorded).TotalSeconds)
      $verified=($argsMatch -and $timeDeltaSeconds -le 10)
    }
    $script:OwnershipDiagnostic=[pscustomobject]@{
      Name=$Name; Pid=$pidToStop; ProcessName=$process.Name
      RecordFound=($record.Count -eq 1); CommandLinePresent=(-not [string]::IsNullOrWhiteSpace($processCommandLine))
      CreationDatePresent=([bool]$processCreated); StartedAt=if($record.Count -eq 1){[string]$record[0].startedAt}else{''}
      ArgumentsMatch=$argsMatch; TimeDeltaSeconds=$timeDeltaSeconds; CommandLine=$processCommandLine
    }
  }
  if(-not $verified){
    if($ExpectedExecutable){
      Write-Host "  Диагностика Proxy: PID=$pidToStop; Name=$($process.Name); CommandLinePresent=$(-not [string]::IsNullOrWhiteSpace($processCommandLine)); CommandLineLength=$($processCommandLine.Length); ExpectedExecutable='$ExpectedExecutable'; EntryPoint='$expectedEntry'; VenvPython='$expectedPython'; EntryMatch=$entryMatch; PythonMatch=$pythonMatch; Exception='$verificationError'" -ForegroundColor DarkYellow
    } elseif($script:OwnershipDiagnostic) {
      $d=$script:OwnershipDiagnostic
      Write-Host ("  Диагностика " + $Name + ": PID=" + $d.Pid + "; ProcessName=" + $d.ProcessName + "; RecordFound=" + $d.RecordFound + "; CommandLinePresent=" + $d.CommandLinePresent + "; CreationDatePresent=" + $d.CreationDatePresent + "; ArgumentsMatch=" + $d.ArgumentsMatch + "; TimeDeltaSeconds=" + $d.TimeDeltaSeconds + "; StartedAt=" + $d.StartedAt + "; CommandLine=" + $d.CommandLine) -ForegroundColor DarkYellow
    }
    Fail "Порт $Port занят PID $pidToStop, но его принадлежность CosmosAssistant не подтверждена. Процесс не остановлен. Проверь диагностические значения выше."
  }
  Write-Host "  Перезапускаю принадлежащий CosmosAssistant компонент $Name (PID $pidToStop, порт $Port)..." -ForegroundColor Yellow
  Stop-Process -Id $pidToStop -Force -ErrorAction Stop
  for($i=0;$i -lt 40;$i++){
    if(-not (Get-PortListenerPids $Port).Count){break}
    Start-Sleep -Milliseconds 250
  }
  if((Get-PortListenerPids $Port).Count){Fail "Процесс $Name остановлен не полностью: порт $Port всё ещё занят."}
  $script:ManagedProcesses=@($script:ManagedProcesses | Where-Object { $_.name -ne $Name })
  Save-LauncherProcesses
}

function Start-LocalProcess([string]$Name,[string]$File,[string[]]$Arguments,[string]$WorkingDirectory){$out=Join-Path $LogDir "$Name.out.log";$err=Join-Path $LogDir "$Name.err.log";if($Arguments -and $Arguments.Count -gt 0){$p=Start-Process -FilePath $File -ArgumentList $Arguments -WorkingDirectory $WorkingDirectory -RedirectStandardOutput $out -RedirectStandardError $err -WindowStyle Hidden -PassThru}else{$p=Start-Process -FilePath $File -WorkingDirectory $WorkingDirectory -RedirectStandardOutput $out -RedirectStandardError $err -WindowStyle Hidden -PassThru};$entry=[pscustomobject]@{name=$Name;pid=$p.Id;startedAt=(Get-Date).ToString('o')};$script:Started += $entry;$script:ManagedProcesses=@($script:ManagedProcesses | Where-Object { $_.name -ne $Name }) + $entry;Save-LauncherProcesses;Write-Host "  Запущен $Name (PID $($p.Id))"}
Write-Host '';Write-Host 'COSMOS ASSISTANT — запуск полного стека' -ForegroundColor Cyan
if(-not(Get-Command node -ErrorAction SilentlyContinue)){Fail 'Node.js не найден в PATH.'}
if(-not(Get-Command npm -ErrorAction SilentlyContinue)){Fail 'npm не найден в PATH.'}
$nv=(& node --version).Trim().TrimStart('v');if([version]$nv -lt [version]'22.12.0'){Fail 'Требуется Node.js >= 22.12.0.'}
$venvDir=Join-Path $Root '.venv-gpt2giga';$pythonExe=Join-Path $venvDir 'Scripts\gpt2giga.exe';$pythonOffice=Join-Path $venvDir 'Scripts\python.exe';$proxyRequirements=Join-Path $ProxyDir 'requirements.txt'
if(-not(Test-Path $pythonExe) -or -not(Test-Path $pythonOffice)){Fail 'Не найдено Python-окружение .venv-gpt2giga. Создай его и установи зависимости по README.'}
if(-not(Test-Path $proxyRequirements)){Fail 'Не найден gpt2giga-proxy\requirements.txt.'}
$installedGpt2Giga=Get-InstalledGpt2Giga $pythonOffice
if($installedGpt2Giga -ne '0.3.3a1'){
  Stop-LocalGpt2Giga $pythonExe
  Write-Host "Обновляю GigaChat Proxy до gpt2giga 0.3.3a1 для поддержки вложений..." -ForegroundColor Yellow
  $installOutput=& $pythonOffice -m pip install --disable-pip-version-check --upgrade -r $proxyRequirements 2>&1 | Out-String
  if($LASTEXITCODE -ne 0){if($installOutput){Write-Host $installOutput};Fail 'Не удалось обновить GigaChat Proxy. Проверь доступ к PyPI и повтори запуск.'}
  $installedGpt2Giga=Get-InstalledGpt2Giga $pythonOffice
  if($installedGpt2Giga -ne '0.3.3a1'){Fail "Ожидалась gpt2giga 0.3.3a1, установлена: $installedGpt2Giga"}
}

if(-not(Test-Path (Join-Path $MastraDir 'node_modules\@mastra\core'))){Fail 'Нет зависимостей Mastra. Сначала выполни supply-chain preflight и npm install --ignore-scripts в cosmos-mastra-bridge-integration.'}
$ProxyEnv=Join-Path $ProxyDir '.env';$MastraEnv=Join-Path $MastraDir '.env'
foreach($pair in @(@($ProxyEnv,(Join-Path $ProxyDir '.env.example')),@($MastraEnv,(Join-Path $MastraDir '.env.example')))){if(-not(Test-Path $pair[0])){Copy-Item $pair[1] $pair[0];Write-Host "Создан шаблон $($pair[0])" -ForegroundColor Yellow}}
$pk=Read-EnvValue $ProxyEnv 'GPT2GIGA_API_KEY';$mk=Read-EnvValue $MastraEnv 'GPT2GIGA_API_KEY';$gc=Read-EnvValue $ProxyEnv 'GIGACHAT_CREDENTIALS'
if(-not $pk -or $pk -match 'replace-with|your-|placeholder'){Fail "Заполни GPT2GIGA_API_KEY в $ProxyEnv."}
if(-not $gc -or $gc -match 'replace-with|your-|placeholder'){Fail "Заполни GIGACHAT_CREDENTIALS в $ProxyEnv."}
if(-not $mk -or $mk -match 'replace-with|your-|placeholder'){Fail "Заполни GPT2GIGA_API_KEY в $MastraEnv."}
if($pk -cne $mk){Fail 'GPT2GIGA_API_KEY в двух .env-файлах не совпадают. Значения не выводятся.'}
$script:Started=@()
$script:ManagedProcesses=@()
if(Test-Path -LiteralPath $ProcessFile){
  try{$loaded=Get-Content -Raw -LiteralPath $ProcessFile | ConvertFrom-Json -ErrorAction Stop;$script:ManagedProcesses=@($loaded | Where-Object { $_.name -and $_.pid -and $_.startedAt })}catch{Fail "Файл launcher-processes.json повреждён или имеет неверный формат: $ProcessFile. Он не изменён."}
}
Stop-ManagedPortProcess 'bridge' 47821 $null
Start-LocalProcess 'bridge' (Get-Command node).Source @('--use-system-ca','server.js') $BridgeDir
if(-not(Wait-Port 47821 'Windows Bridge')){Fail 'Bridge не запустился. См. launcher-logs\bridge.err.log.'}
Stop-ManagedPortProcess -Name 'proxy' -Port 8090 -ExpectedExecutable $pythonExe
Start-LocalProcess 'proxy' $pythonExe @() $ProxyDir
if(-not(Wait-Port 8090 'GigaChat Proxy')){Fail 'Proxy не запустился. Проверь credentials и launcher-logs\proxy.err.log.'}
$tokenPath=Join-Path $env:USERPROFILE '.cosmos-pc-bridge\access-token';for($i=0;$i -lt 10 -and -not(Test-Path $tokenPath);$i++){Start-Sleep -Milliseconds 500}
if(-not(Test-Path $tokenPath)){Fail "Не найден токен Bridge: $tokenPath"};$token=(Get-Content -Raw -LiteralPath $tokenPath).Trim();if(-not $token){Fail 'Файл токена Bridge пуст.'}
Stop-ManagedPortProcess 'mastra' 8091 $null
Start-LocalProcess 'mastra' (Get-Command node).Source @('--env-file=.env','scripts/mastra-http.mjs') $MastraDir
if(-not(Wait-Port 8091 'Mastra API')){Fail 'Mastra не запустился. См. launcher-logs\mastra.err.log.'}
$headers=@{Authorization="Bearer $token"};$health=$null
for($i=0;$i -lt 15;$i++){try{$health=Invoke-RestMethod -Uri 'http://127.0.0.1:8091/health' -Headers $headers -TimeoutSec 4;break}catch{Start-Sleep -Seconds 1}}
if(-not $health){Fail 'Mastra API не прошёл авторизованную проверку /health.'}
$bo=[bool]$health.bridge.online;$po=[bool]$health.proxy.online
Write-Host '';Write-Host 'Проверка соединений:' -ForegroundColor Cyan
Write-Host "  Bridge: $(if($bo){'ONLINE'}else{'OFFLINE'})";Write-Host "  Proxy:  $(if($po){'ONLINE'}else{'OFFLINE'})";Write-Host "  Mastra: $(if($health.mastra.online){'ONLINE'}else{'OFFLINE'})"
Save-LauncherProcesses
if(-not $bo -or -not $po){Write-Host "Сервисы запущены, но цепочка не готова. Журналы: $LogDir" -ForegroundColor Yellow;exit 2}
Write-Host 'Все три компонента отвечают. UI: http://127.0.0.1:47821' -ForegroundColor Green
if(-not $NoBrowser){Start-Process 'http://127.0.0.1:47821'}
