$ErrorActionPreference = 'Stop'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

$NodeBin = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $NodeBin) {
  $AgyNode = Join-Path $env:LOCALAPPDATA 'Programs\Antigravity\bin\agy-node.exe'
  if (Test-Path $AgyNode) { $NodeBin = $AgyNode }
}
if (-not $NodeBin) {
  throw '未找到 Node.js 或 Antigravity 内置 agy-node'
}

& $NodeBin (Join-Path $ScriptDir 'scripts\uninstall.mjs') @args
