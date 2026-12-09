# Read-only: oldest/newest write times and per-day file creation in the live .lancedb.
$ErrorActionPreference = 'SilentlyContinue'
$p = 'D:\ExSecAI-Data\MEMORY\.lancedb'
$f = Get-ChildItem -Recurse -Force -File $p
Write-Output ("files  = " + $f.Count)
Write-Output ("bytes  = " + (($f | Measure-Object -Property Length -Sum).Sum))
Write-Output ("oldest = " + (($f | Sort-Object LastWriteTime | Select-Object -First 1).LastWriteTime))
Write-Output ("newest = " + (($f | Sort-Object LastWriteTime | Select-Object -Last 1).LastWriteTime))
Write-Output "--- files per day (LastWriteTime) ---"
$f | Group-Object { $_.LastWriteTime.ToString('yyyy-MM-dd') } | Sort-Object Name | ForEach-Object {
  Write-Output ("  " + $_.Name + "  " + $_.Count)
}
Write-Output "--- old backup, for contrast ---"
$o = Get-ChildItem -Recurse -Force -File 'D:\ExSecAI-Data\MEMORY\.lancedb.old-20260729'
Write-Output ("files  = " + $o.Count)
Write-Output ("newest = " + (($o | Sort-Object LastWriteTime | Select-Object -Last 1).LastWriteTime))
