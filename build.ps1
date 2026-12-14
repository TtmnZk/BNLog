# 一键构建（纯网页版）：frontend/ → server/public/ + 语法自检
#
#   powershell -File .\build.ps1                     # 重新生成 server/public/ 并自检
#   powershell -File .\build.ps1 -Bump 7             # 版本改成「当前日期.7」，写入 server/wrangler.toml
#   powershell -File .\build.ps1 -Bump 2026-11-24.1  # 换天时直接给完整版本号
#
# 本脚本兼容 Windows PowerShell 5.1 与 pwsh 7。

param(
  [string]$Bump = ''
)

$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
$Server = Join-Path $Root 'server'
$Wrangler = Join-Path $Server 'wrangler.toml'

$Node = $env:BNLOG_NODE
if (-not $Node) {
  $found = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($found) { $Node = $found.Source } else { throw "找不到 node.exe，请先安装 Node 24+" }
}

# ---------- 0) 可选：更新版本号（server/wrangler.toml） ----------
if ($Bump -ne '') {
  $pattern = 'BUILD\s*=\s*"\d{4}-\d{2}-\d{2}\.\d+"'
  $raw = [IO.File]::ReadAllText($Wrangler, [Text.Encoding]::UTF8)

  if ($Bump -match '^\d{4}-\d{2}-\d{2}\.\d+$') {
    $newBuild = $Bump
  } else {
    $m = [regex]::Match($raw, 'BUILD\s*=\s*"(\d{4}-\d{2}-\d{2})\.(\d+)"')
    if (-not $m.Success) { throw "在 wrangler.toml 里找不到 BUILD 常量" }
    $newBuild = "$($m.Groups[1].Value).$Bump"
  }

  if ($raw -notmatch $pattern) { throw "在 wrangler.toml 里找不到 BUILD 常量" }
  $next = [regex]::Replace($raw, $pattern, "BUILD = `"$newBuild`"")
  [IO.File]::WriteAllText($Wrangler, $next, (New-Object Text.UTF8Encoding($false)))
  Write-Host "== wrangler.toml → BUILD = $newBuild"
}

# ---------- 1) 前端 → server/public/ ----------
Write-Host "== 生成 server/public/"
Push-Location $Server
try { & $Node scripts\build_public.mjs } finally { Pop-Location }

# ---------- 2) JS 语法自检 ----------
& $Node --check (Join-Path $Server 'public\app.js')
if ($LASTEXITCODE -ne 0) { throw "public/app.js 语法检查失败" }
Write-Host "== public/app.js 语法 OK"