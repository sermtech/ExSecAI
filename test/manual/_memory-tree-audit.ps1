$ErrorActionPreference = 'Stop'
$root = 'D:\ExSecAI-Data\MEMORY'
$now = Get-Date

Write-Output "=== Top-level dirs under MEMORY, with counts and newest mtime ==="
Get-ChildItem -LiteralPath $root -Force | ForEach-Object {
    $item = $_
    if ($item.PSIsContainer) {
        try {
            $files = Get-ChildItem -LiteralPath $item.FullName -Recurse -Force -File -ErrorAction SilentlyContinue
            $count = $files.Count
            $newest = ($files | Sort-Object LastWriteTime -Descending | Select-Object -First 1).LastWriteTime
            $last3d = ($files | Where-Object { $_.LastWriteTime -ge $now.AddDays(-3) }).Count
            $last7d = ($files | Where-Object { $_.LastWriteTime -ge $now.AddDays(-7) }).Count
            $last30d = ($files | Where-Object { $_.LastWriteTime -ge $now.AddDays(-30) }).Count
            [PSCustomObject]@{
                Name = $item.Name
                TotalFiles = $count
                Last3Days = $last3d
                Last7Days = $last7d
                Last30Days = $last30d
                NewestMTime = $newest
            }
        } catch {
            [PSCustomObject]@{ Name = $item.Name; TotalFiles = 'ERROR'; Last3Days='-'; Last7Days='-'; Last30Days='-'; NewestMTime = $_.Exception.Message }
        }
    } else {
        [PSCustomObject]@{ Name = $item.Name; TotalFiles = '(file)'; Last3Days='-'; Last7Days='-'; Last30Days='-'; NewestMTime = $item.LastWriteTime }
    }
} | Format-Table -AutoSize | Out-String -Width 300

Write-Output "=== Newest 20 files by LastWriteTime under MEMORY (full tree) ==="
Get-ChildItem -LiteralPath $root -Recurse -Force -File -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 20 FullName, Length, LastWriteTime |
    Format-Table -AutoSize | Out-String -Width 300
