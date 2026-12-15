$ErrorActionPreference='Stop'
$Root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$File=Join-Path $Root 'cosmos-mastra-bridge-integration\workspace\launcher-processes.json'
if(-not(Test-Path $File)){Write-Host 'Нет списка процессов, запущенных START-COSMOS.' -ForegroundColor Yellow;exit 0}
$items=@(Get-Content -Raw -LiteralPath $File|ConvertFrom-Json)
foreach($serviceName in @('mastra','proxy','bridge')){foreach($item in @($items|Where-Object{$_.name -eq $serviceName})){
 $proc=Get-Process -Id ([int]$item.pid) -ErrorAction SilentlyContinue
 if(-not $proc){Write-Host "$($item.name): уже остановлен";continue}
 try{$cmd=(Get-CimInstance Win32_Process -Filter "ProcessId = $($item.pid)" -ErrorAction Stop).CommandLine;$expected=switch($item.name){'bridge'{'server.js'}'proxy'{'gpt2giga.exe'}'mastra'{'mastra-http.mjs'}default{''}}
  if($expected -and $cmd -like "*$expected*"){Stop-Process -Id $item.pid -Force;Write-Host "$($item.name): остановлен"}else{Write-Host "$($item.name): PID занят другим процессом, пропущен" -ForegroundColor Yellow}
 }catch{Write-Host "$($item.name): не удалось проверить/остановить: $($_.Exception.Message)" -ForegroundColor Yellow}
}}
Remove-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
Write-Host 'Готово. Ранее запущенные процессы не затронуты.' -ForegroundColor Green
