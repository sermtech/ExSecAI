$ErrorActionPreference = 'Stop'
$root = 'D:\ExSecAI-Data\MEMORY\.lancedb'

$files = Get-ChildItem -LiteralPath $root -Recurse -Force -File -ErrorAction SilentlyContinue

Write-Output "=== .lancedb file count by day (LastWriteTime) ==="
$files | Group-Object { $_.LastWriteTime.ToString('yyyy-MM-dd') } | Sort-Object Name |
    Select-Object Name, Count | Format-Table -AutoSize | Out-String -Width 200

Write-Output "=== .lancedb total size ==="
$totalBytes = ($files | Measure-Object -Property Length -Sum).Sum
Write-Output ("{0:N0} bytes across {1:N0} files" -f $totalBytes, $files.Count)

Write-Output "=== oldest 10 files in .lancedb ==="
$files | Sort-Object LastWriteTime | Select-Object -First 10 FullName, LastWriteTime | Format-Table -AutoSize | Out-String -Width 250

Write-Output "=== count by immediate subfolder under .lancedb ==="
$files | Group-Object { ($_.FullName.Substring($root.Length+1) -split '\\')[0] } | Sort-Object Count -Descending |
    Select-Object Name, Count | Format-Table -AutoSize | Out-String -Width 200
