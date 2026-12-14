# 手动备份线上库：触发一次 KV 备份 → 下载 JSON → 只留最近 N 份
#
#   pwsh -File scripts\backup.ps1
#   pwsh -File scripts\backup.ps1 -Keep 20
#   pwsh -File scripts\backup.ps1 -Base http://127.0.0.1:8787   # 备桌面版本地库
#
# 备份落在 <项目根>\backups\bnlog-<yyyyMMdd-HHmmss>.json；backups\ 已在 .gitignore。
# /api/backup 要管理员会话，这里用 .secrets 里的 COOKIE_SECRET 现签一个（同 dev-session.mjs）。

param(
  [int]$Keep = 10,
  [string]$Base = '',
  [string]$OutDir = ''
)

$ErrorActionPreference = 'Stop'
$Server = Split-Path -Parent $PSScriptRoot
$Project = Split-Path -Parent $Server
if (-not $OutDir) { $OutDir = Join-Path $Project 'backups' }

# ---- 1. 凭据 --------------------------------------------------------------
$secrets = Join-Path $Server '.secrets'
if (-not (Test-Path $secrets)) { throw "找不到 $secrets" }
foreach ($line in [IO.File]::ReadAllLines($secrets, [Text.Encoding]::UTF8)) {
  if ($line -match '^\s*([A-Z_0-9]+)\s*=\s*(.+?)\s*$') {
    Set-Item -Path "env:$($Matches[1])" -Value $Matches[2]
  }
}
if (-not $env:COOKIE_SECRET) { throw '.secrets 里没有 COOKIE_SECRET（/api/backup 需要有效会话）' }

if (-not $Base) {
  $wranglerFile = Join-Path $Server 'wrangler.toml'
  if (Test-Path $wranglerFile) {
    $toml = [IO.File]::ReadAllText($wranglerFile, [Text.Encoding]::UTF8)
    $bm = [regex]::Match($toml, 'PUBLIC_ORIGIN\s*=\s*"([^"]+)"')
    if ($bm.Success) { $Base = $bm.Groups[1].Value.TrimEnd('/') }
  }
}
if (-not $Base) { throw '请通过 -Base 传入目标站点地址，或在 server/wrangler.toml 配置 PUBLIC_ORIGIN' }

$adminUid = ($env:ADMIN_OSU_IDS -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ } | Select-Object -First 1)
if (-not $adminUid) { $adminUid = '100001' }
$cookie = "$(& node (Join-Path $Server 'scripts\dev-session.mjs') $adminUid BackupScript)".Trim()
if (-not $cookie) { throw 'dev-session.mjs 没有输出 cookie' }

# PowerShell 5.1 会把 -Headers 里的 Cookie 丢掉（.NET 受限头），所以用 WebSession 传
$uri = [Uri]$Base
$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$session.Cookies.Add((New-Object System.Net.Cookie('bnlog_admin', $cookie, '/', $uri.Host)))

# ---- 2. 触发一次新备份 ----------------------------------------------------
$run = Invoke-RestMethod -Uri "$Base/api/backup?run=1" -WebSession $session -TimeoutSec 60
if (-not $run.ok) { throw "触发备份失败：$($run.error)" }
Write-Host ("== 已生成备份：{0}  cards={1} columns={2} tags={3}" -f $run.key, $run.counts.cards, $run.counts.columns, $run.counts.tags)

# ---- 3. 下载 --------------------------------------------------------------
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$file = Join-Path $OutDir "bnlog-$stamp.json"
Invoke-WebRequest -Uri "$Base/api/backup" -WebSession $session -OutFile $file -TimeoutSec 120

$json = [IO.File]::ReadAllText($file, [Text.Encoding]::UTF8)
if ($json -notmatch '"cards"') { throw "下载内容不像备份 JSON：$file" }
$data = $json | ConvertFrom-Json
Write-Host ("== 已保存：{0}（cards={1} columns={2} tags={3}，{4} KB）" -f $file, $data.counts.cards, $data.counts.columns, $data.counts.tags, [math]::Round((Get-Item $file).Length / 1KB))

# ---- 4. 只留最近 $Keep 份 -------------------------------------------------
$files = @(Get-ChildItem $OutDir -Filter 'bnlog-*.json' | Sort-Object LastWriteTime -Descending)
if ($files.Count -gt $Keep) {
  $files | Select-Object -Skip $Keep | ForEach-Object {
    Remove-Item $_.FullName -Force
    Write-Host "   删除旧备份 $($_.Name)"
  }
}
Write-Host "== 目录里现有 $((Get-ChildItem $OutDir -Filter 'bnlog-*.json').Count) 份备份"
