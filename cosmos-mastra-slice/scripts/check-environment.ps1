$ErrorActionPreference = 'Stop'
function Get-Version([string]$Command, [string]$Arguments) {
  $output = & $Command $Arguments 2>&1
  if ($LASTEXITCODE -ne 0) { throw "Не удалось выполнить: $Command $Arguments`n$output" }
  return ($output | Select-Object -First 1).ToString().Trim()
}
$node = Get-Version 'node' '--version'
$npm = Get-Version 'npm' '--version'
$python = $null
foreach ($candidate in @('py', 'python', 'python3')) {
  if (Get-Command $candidate -ErrorAction SilentlyContinue) {
    try {
      if ($candidate -eq 'py') { $python = (& py -3 --version 2>&1 | Out-String).Trim() }
      else { $python = (& $candidate --version 2>&1 | Out-String).Trim() }
      if ($LASTEXITCODE -eq 0 -and $python) { break }
    } catch { $python = $null }
  }
}
Write-Host "Node:   $node"
Write-Host "npm:    $npm"
Write-Host "Python: $(if ($python) { $python } else { 'NOT FOUND' })"
if ([version]($node.TrimStart('v')) -lt [version]'22.12.0') { throw 'Требуется Node.js >= 22.12.0.' }
if ([version]$npm -lt [version]'10.0.0') { throw 'Требуется npm >= 10.0.0.' }
if (-not $python -or $python -notmatch '(\d+)\.(\d+)') { throw 'Python 3.10+ не найден.' }
$major = [int]$Matches[1]; $minor = [int]$Matches[2]
if (($major -lt 3) -or ($major -eq 3 -and $minor -lt 10)) { throw 'Для gpt2giga требуется Python >= 3.10.' }
Write-Host 'Environment preflight: PASS' -ForegroundColor Green
