# 把 schema.sql / seed.sql / 迁移文件推到远程 D1（走 REST API，不依赖 wrangler 的 fetch）
#
#   powershell -File scripts\push-d1.ps1 -Yes                     # schema + seed（会清空数据）
#   powershell -File scripts\push-d1.ps1 -Only schema -Yes        # 只建表（DROP+CREATE，会清空）
#   powershell -File scripts\push-d1.ps1 -Only seed -Yes          # 只灌数据
#   powershell -File scripts\push-d1.ps1 -File migrations\0002_x.sql   # 只跑一个 SQL 文件
#   powershell -File scripts\push-d1.ps1 -Migrate                 # 跑 migrations\ 里没应用过的
#
# 需要 server\.secrets 里的 CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID，
# 以及 wrangler.toml 里的 database_id。

param(
  [ValidateSet('all', 'schema', 'seed')] [string]$Only = 'all',
  [string]$File = '',
  [switch]$Migrate,
  [switch]$Yes,
  [int]$TimeoutSec = 60
)

$ErrorActionPreference = 'Stop'
$Server = Split-Path -Parent $PSScriptRoot

# ---- 参数互斥检查 ----------------------------------------------------------
if ($Migrate -and ($File -or $Only -ne 'all')) { throw '-Migrate 不能和 -File / -Only 一起用' }
if ($File -and $Only -ne 'all') { throw '-File 不能和 -Only 一起用（一个文件就一条路径）' }
if ($File) {
  if (-not [IO.Path]::IsPathRooted($File)) { $File = Join-Path $Server $File }
  if (-not (Test-Path $File)) { throw "找不到 -File 指定的 SQL：$File" }
}

# ---- 读凭据 ----------------------------------------------------------------
$secrets = Join-Path $Server '.secrets'
if (-not (Test-Path $secrets)) { throw "找不到 $secrets" }
foreach ($line in [IO.File]::ReadAllLines($secrets, [Text.Encoding]::UTF8)) {
  if ($line -match '^\s*([A-Z_0-9]+)\s*=\s*(.+?)\s*$') {
    Set-Item -Path "env:$($Matches[1])" -Value $Matches[2]
  }
}
if (-not $env:CLOUDFLARE_API_TOKEN) { throw '.secrets 里没有 CLOUDFLARE_API_TOKEN' }
if (-not $env:CLOUDFLARE_ACCOUNT_ID) { throw '.secrets 里没有 CLOUDFLARE_ACCOUNT_ID' }

# ---- 读 database_id --------------------------------------------------------
$toml = [IO.File]::ReadAllText((Join-Path $Server 'wrangler.toml'), [Text.Encoding]::UTF8)
$m = [regex]::Match($toml, 'database_id\s*=\s*"([^"]+)"')
if (-not $m.Success) { throw 'wrangler.toml 里没有 database_id' }
$dbId = $m.Groups[1].Value
if ($dbId -match 'REPLACE') { throw "database_id 还是占位符：$dbId" }

$base = "https://api.cloudflare.com/client/v4/accounts/$($env:CLOUDFLARE_ACCOUNT_ID)/d1/database/$dbId"
$headers = @{ Authorization = "Bearer $env:CLOUDFLARE_API_TOKEN" }

# ---- 极简 SQL 切分：跳过注释、识别 '' 转义、按字符串外的 ; 切 --------------
function Split-Sql([string]$sql) {
  $list = New-Object System.Collections.ArrayList
  $sb = New-Object System.Text.StringBuilder
  $inStr = $false
  $i = 0
  while ($i -lt $sql.Length) {
    $ch = $sql[$i]
    if ($inStr) {
      [void]$sb.Append($ch)
      if ($ch -eq "'") {
        if ($i + 1 -lt $sql.Length -and $sql[$i + 1] -eq "'") { [void]$sb.Append("'"); $i += 2; continue }
        $inStr = $false
      }
      $i++
      continue
    }
    if ($ch -eq "'") { $inStr = $true; [void]$sb.Append($ch); $i++; continue }
    if ($ch -eq '-' -and $i + 1 -lt $sql.Length -and $sql[$i + 1] -eq '-') {
      while ($i -lt $sql.Length -and $sql[$i] -ne "`n") { $i++ }
      continue
    }
    if ($ch -eq ';') {
      $s = $sb.ToString().Trim()
      if ($s) { [void]$list.Add($s) }
      [void]$sb.Clear()
      $i++
      continue
    }
    [void]$sb.Append($ch)
    $i++
  }
  $s = $sb.ToString().Trim()
  if ($s) { [void]$list.Add($s) }
  return , $list
}

function Invoke-D1Sql([string]$sql) {
  $json = @{ sql = $sql } | ConvertTo-Json -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  $res = Invoke-RestMethod -Uri "$base/query" -Method Post -Headers $headers -ContentType 'application/json' -Body $bytes -TimeoutSec $TimeoutSec
  if (-not $res.success) {
    $msg = ($res.errors | ForEach-Object { "$($_.code): $($_.message)" }) -join ' | '
    throw "D1 执行失败：$msg`nSQL: $($sql.Substring(0, [Math]::Min(200, $sql.Length)))"
  }
  return $res
}

function Push-File([string]$path, [string]$label) {
  $sqlText = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
  $stmts = Split-Sql $sqlText
  Write-Host "== $label：$(Split-Path -Leaf $path) 共 $($stmts.Count) 条语句"
  $n = 0
  $t0 = Get-Date
  foreach ($s in $stmts) {
    Invoke-D1Sql $s | Out-Null
    $n++
    if ($n % 25 -eq 0 -or $n -eq $stmts.Count) {
      $sec = [math]::Round(((Get-Date) - $t0).TotalSeconds, 1)
      Write-Host ("   {0}/{1}  ({2}s)" -f $n, $stmts.Count, $sec)
    }
  }
}

function Quote-Sql([string]$s) { return $s.Replace("'", "''") }

# ---- 迁移：migrations\NNNN_*.sql + schema_migrations 版本表 -----------------
if ($Migrate) {
  Invoke-D1Sql "CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)" | Out-Null
  $applied = @{}
  $rows = (Invoke-D1Sql 'select id from schema_migrations').result[0].results
  foreach ($r in $rows) { $applied[[string]$r.id] = $true }

  $dir = Join-Path $Server 'migrations'
  if (-not (Test-Path $dir)) { throw "找不到迁移目录：$dir" }
  $files = @(Get-ChildItem $dir -Filter '*.sql' | Sort-Object Name)
  if ($files.Count -eq 0) { Write-Host '== migrations\ 里没有 SQL 文件'; }

  $ran = 0
  foreach ($f in $files) {
    $id = $f.BaseName
    if ($applied.ContainsKey($id)) { Write-Host "== 跳过（已应用）：$id"; continue }
    Push-File $f.FullName '迁移'
    Invoke-D1Sql "INSERT INTO schema_migrations (id, applied_at) VALUES ('$(Quote-Sql $id)', datetime('now'))" | Out-Null
    Write-Host "== 已记录：$id"
    $ran++
  }
  Write-Host "== 本次应用 $ran 个迁移（共 $($files.Count) 个）"
}

# ---- 单文件 ----------------------------------------------------------------
if ($File) { Push-File $File '自定义 SQL' }

# ---- schema / seed（会清空数据，必须 -Yes） --------------------------------
if (-not $File -and -not $Migrate) {
  if (-not $Yes) {
    Write-Host '!! schema.sql 是 DROP+CREATE，会清空 cards / board_columns / tags / settings 全部数据。'
    throw '确认要重建并灌库后，加 -Yes 重跑（例如 -Only schema -Yes）'
  }
  if ($Only -eq 'all' -or $Only -eq 'schema') { Push-File (Join-Path $Server 'schema.sql') '建表' }
  if ($Only -eq 'all' -or $Only -eq 'seed') { Push-File (Join-Path $Server 'seed.sql') '灌数据' }

  # ---- 收尾核对 ------------------------------------------------------------
  $check = Invoke-D1Sql "select (select count(*) from cards) as cards, (select count(*) from board_columns) as cols, (select count(*) from tags) as tags, (select count(*) from settings) as settings"
  $row = $check.result[0].results[0]
  Write-Host ""
  Write-Host ("== 核对：cards={0}  columns={1}  tags={2}  settings={3}" -f $row.cards, $row.cols, $row.tags, $row.settings)
}
