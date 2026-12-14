# 一键部署 Worker：读 .secrets → 配好 node/代理 → wrangler deploy → 轮询 /api/status 校验 ver
#
#   pwsh -File scripts\deploy.ps1
#   pwsh -File scripts\deploy.ps1 -ExpectVer 2026-11-13.1 -TimeoutSec 180
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\deploy.ps1
#
# wrangler 的退出码不可信（代理提示写到 stderr，PowerShell 会当错误），
# 所以成败按两条判：输出里出现 Deployed / Version ID，且 /api/status 的 ver 等于期望值。

param(
  [string]$ExpectVer = '',
  [int]$TimeoutSec = 120,
  [string]$Base = ''
)

$ErrorActionPreference = 'Stop'
$Server = Split-Path -Parent $PSScriptRoot

# ---- 1. 凭据 --------------------------------------------------------------
$secrets = Join-Path $Server '.secrets'
if (-not (Test-Path $secrets)) { throw "找不到 $secrets（需要 CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID）" }
foreach ($line in [IO.File]::ReadAllLines($secrets, [Text.Encoding]::UTF8)) {
  if ($line -match '^\s*([A-Z_0-9]+)\s*=\s*(.+?)\s*$') {
    Set-Item -Path "env:$($Matches[1])" -Value $Matches[2]
  }
}
if (-not $env:CLOUDFLARE_API_TOKEN) { throw '.secrets 里没有 CLOUDFLARE_API_TOKEN' }
if (-not $env:CLOUDFLARE_ACCOUNT_ID) { throw '.secrets 里没有 CLOUDFLARE_ACCOUNT_ID' }

# ---- 2. 期望版本与目标域名（默认读 wrangler.toml）---------------------------
$toml = $null
if (-not $ExpectVer -or -not $Base) {
  $wranglerFile = Join-Path $Server 'wrangler.toml'
  if (-not (Test-Path $wranglerFile)) { throw "找不到 $wranglerFile" }
  $toml = [IO.File]::ReadAllText($wranglerFile, [Text.Encoding]::UTF8)
}
if (-not $ExpectVer) {
  $m = [regex]::Match($toml, 'BUILD\s*=\s*"([^"]+)"')
  if (-not $m.Success) { throw 'wrangler.toml 里没有 BUILD' }
  $ExpectVer = $m.Groups[1].Value
}
if (-not $Base) {
  $bm = [regex]::Match($toml, 'PUBLIC_ORIGIN\s*=\s*"([^"]+)"')
  if (-not $bm.Success) { throw 'wrangler.toml 里没有 PUBLIC_ORIGIN（可用 -Base 参数传入）' }
  $Base = $bm.Groups[1].Value.TrimEnd('/')
}

# ---- 3. PATH 与代理 -------------------------------------------------------
$env:PATH = "C:\Program Files\nodejs;$env:APPDATA\npm;" + $env:PATH
$env:NODE_USE_ENV_PROXY = '1'
if (-not $env:HTTPS_PROXY) { $env:HTTPS_PROXY = 'http://127.0.0.1:7897' }
if (-not $env:HTTP_PROXY)  { $env:HTTP_PROXY  = $env:HTTPS_PROXY }

# ---- 4. 找 wrangler（本地依赖优先，其次全局）------------------------------
$Wrangler = ''
foreach ($c in @((Join-Path $Server 'node_modules\.bin\wrangler.cmd'), (Join-Path $env:APPDATA 'npm\wrangler.cmd'))) {
  if (Test-Path $c) { $Wrangler = $c; break }
}
if (-not $Wrangler) {
  $cmd = Get-Command wrangler -ErrorAction SilentlyContinue
  if ($cmd) { $Wrangler = $cmd.Source }
}
if (-not $Wrangler) { throw '找不到 wrangler（npm i -g wrangler@4 或先在 server\ 里 npm install）' }

Write-Host "== 期望版本：$ExpectVer"
Write-Host "== wrangler：$Wrangler"
Write-Host "== 代理：$($env:HTTPS_PROXY)"

# ---- 5. 部署（退出码不作判据）--------------------------------------------
# PS 5.1 直接 `& wrangler.cmd 2>&1` 经常只抓到 stderr 的一行，用重定向文件最稳
$outFile = Join-Path $env:TEMP "bnlog-deploy-$([guid]::NewGuid().ToString('N')).log"
Push-Location $Server
try {
  $p = Start-Process -FilePath $Wrangler -ArgumentList 'deploy' -NoNewWindow -Wait -PassThru `
    -RedirectStandardOutput $outFile -RedirectStandardError "$outFile.err"
} finally {
  Pop-Location
}
$log = @()
if (Test-Path $outFile) { $log += Get-Content $outFile -Encoding UTF8 }
if (Test-Path "$outFile.err") { $log += Get-Content "$outFile.err" -Encoding UTF8 }
$log | ForEach-Object { Write-Host $_ }
$text = $log -join "`n"
Remove-Item $outFile, "$outFile.err" -ErrorAction SilentlyContinue

$vm = [regex]::Match($text, 'Version ID:\s*([0-9a-f-]{36})')
if ($vm.Success) { Write-Host "== 新 Version ID：$($vm.Groups[1].Value)" }
if ($text -notmatch 'Deployed|Version ID|Uploaded') {
  throw 'wrangler 没有报告部署成功（看上面输出；token/代理失效是最常见原因）'
}

# ---- 6. 轮询 /api/status --------------------------------------------------
Write-Host "== 轮询 $Base/api/status（最多 $TimeoutSec 秒）"
$deadline = (Get-Date).AddSeconds($TimeoutSec)
$ver = ''
do {
  Start-Sleep -Seconds 3
  try {
    $st = Invoke-RestMethod -Uri "$Base/api/status" -TimeoutSec 15
    $ver = [string]$st.ver
    if ($ver -eq $ExpectVer) { break }
    Write-Host "   ver=$ver（期望 $ExpectVer）"
  } catch {
    Write-Host "   请求失败，重试：$($_.Exception.Message)"
  }
} while ((Get-Date) -lt $deadline)

if ($ver -ne $ExpectVer) {
  throw "部署后 ver 是 '$ver'，期望 '$ExpectVer'（已等 $TimeoutSec 秒）"
}

if ($ExpectVer -eq '') { throw '期望版本为空' }
Write-Host "== OK：线上 ver = $ver"
exit 0
