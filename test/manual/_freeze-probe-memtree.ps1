$ErrorActionPreference='SilentlyContinue'
$mem = 'D:\ExSecAI-Data\MEMORY'
"=== MEMORY top-level entries: files-under, created, lastwrite (sorted by files) ==="
$rows = Get-ChildItem -LiteralPath $mem -Force | ForEach-Object {
  if ($_.PSIsContainer) {
    $n = ([System.IO.Directory]::EnumerateFiles($_.FullName, '*', 'AllDirectories') | Measure-Object).Count
  } else { $n = 1 }
  [pscustomobject]@{ files=$n; created=$_.CreationTime.ToString('yyyy-MM-dd HH:mm'); written=$_.LastWriteTime.ToString('yyyy-MM-dd HH:mm'); name=$_.Name }
}
$rows | Sort-Object files -Descending | Select-Object -First 25 | Format-Table -AutoSize | Out-String -Width 200
"total files under MEMORY = " + (($rows | Measure-Object files -Sum).Sum)
"=== anything under MEMORY created in the last 10 days with >100 files (dirs only, depth<=2) ==="
Get-ChildItem -LiteralPath $mem -Directory -Force -Recurse -Depth 2 | Where-Object { $_.CreationTime -gt (Get-Date).AddDays(-10) } | ForEach-Object {
  $n = ([System.IO.Directory]::EnumerateFiles($_.FullName, '*', 'AllDirectories') | Measure-Object).Count
  if ($n -gt 100) { "{0,7} {1} {2}" -f $n, $_.CreationTime.ToString('yyyy-MM-dd HH:mm'), $_.FullName }
}
"=== quarantine manifest (MEMORY lines) ==="
Get-Content 'E:\_ExSecAI-repo-data-quarantine\MANIFEST.txt' | Select-String -Pattern 'MEMORY|lancedb' | Select-Object -First 10
"=== repo MEMORY (should be seeded skeleton only) ==="
if (Test-Path 'E:\PROJECTS\exsecai\MEMORY') { ([System.IO.Directory]::EnumerateFiles('E:\PROJECTS\exsecai\MEMORY','*','AllDirectories') | Measure-Object).Count } else { 'absent' }
