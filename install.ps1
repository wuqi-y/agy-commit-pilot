$ErrorActionPreference = 'Stop'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

$NodeBin = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $NodeBin) {
  $AgyNode = Join-Path $env:LOCALAPPDATA 'Programs\Antigravity\bin\agy-node.exe'
  if (Test-Path $AgyNode) { $NodeBin = $AgyNode }
}
if (-not $NodeBin) {
  throw '未找到 Node.js 或 Antigravity 内置 agy-node，请先安装 Node.js >= 22'
}

if (-not (Test-Path (Join-Path $ScriptDir 'dist\app.html'))) {
  Push-Location $ScriptDir
  try { npm run build } finally { Pop-Location }
}

& $NodeBin (Join-Path $ScriptDir 'scripts\install.mjs') @args
