$ErrorActionPreference = 'Continue'

Write-Output "=== CaptureService_b6bc1a69 - full event detail (System log, 09-16) ==="
$cs = Get-WinEvent -FilterHashtable @{LogName='System'; StartTime='2026-09-16T00:00:00'; EndTime='2026-09-17T00:00:00'} -ErrorAction SilentlyContinue |
    Where-Object { $_.Message -match 'CaptureService' }
foreach ($e in $cs) {
    Write-Output "----- $($e.TimeCreated) Id=$($e.Id) Provider=$($e.ProviderName) -----"
    Write-Output $e.Message
    Write-Output ""
}

Write-Output ""
Write-Output "=== What is CaptureService? (service registry lookup) ==="
Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'CaptureService' } | Select-Object Name, DisplayName, Status
Get-CimInstance Win32_Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'CaptureService' } | Select-Object Name, DisplayName, PathName, StartName

Write-Output ""
Write-Output "=== smartcrawler logs directory full listing (looking for rotated/other log files) ==="
$logsDir = "$env:LOCALAPPDATA\smartcrawler\logs"
if (Test-Path $logsDir) {
    Get-ChildItem $logsDir -ErrorAction SilentlyContinue | Select-Object Name, Length, LastWriteTime | Format-Table -AutoSize
} else {
    Write-Output "NOT FOUND: $logsDir"
}
Write-Output ""
Write-Output "=== Full smartcrawler dir listing (top level + immediate subdirs) ==="
$scDir = "$env:LOCALAPPDATA\smartcrawler"
if (Test-Path $scDir) {
    Get-ChildItem $scDir -ErrorAction SilentlyContinue | Select-Object Name, LastWriteTime, @{N='IsDir';E={$_.PSIsContainer}} | Format-Table -AutoSize
}

Write-Output ""
Write-Output "=== bridge.log: lines between 16:50 and 20:20 on 09-16 (if any exist beyond last line already seen) ==="
$bl = "$env:LOCALAPPDATA\smartcrawler\logs\bridge.log"
if (Test-Path $bl) {
    Select-String -Path $bl -Pattern '2026-09-16 (1[789]|20):' -ErrorAction SilentlyContinue | Select-Object -Last 60 | ForEach-Object { Write-Output $_.Line }
}
