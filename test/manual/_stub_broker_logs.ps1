$ErrorActionPreference = 'Continue'

$stub = "$env:LOCALAPPDATA\smartcrawler\logs\stub.log"
$broker = "$env:LOCALAPPDATA\smartcrawler\logs\broker.log"
$stderr = "$env:LOCALAPPDATA\smartcrawler\logs\bridge.stderr.log"

Write-Output "=== stub.log: size / times ==="
if (Test-Path $stub) { Get-Item $stub | Select-Object Length, CreationTime, LastWriteTime }

Write-Output ""
Write-Output "=== stub.log: lines from 2026-09-16 19:00 to 20:30 ==="
if (Test-Path $stub) {
    Select-String -Path $stub -Pattern '2026-09-16 (19|20):' -ErrorAction SilentlyContinue | Select-Object -First 300 | ForEach-Object { Write-Output $_.Line }
}

Write-Output ""
Write-Output "=== broker.log: size / times ==="
if (Test-Path $broker) { Get-Item $broker | Select-Object Length, CreationTime, LastWriteTime }

Write-Output ""
Write-Output "=== broker.log: lines from 2026-09-16 14:00 to 20:30 ==="
if (Test-Path $broker) {
    Select-String -Path $broker -Pattern '2026-09-16 (1[4-9]|20):' -ErrorAction SilentlyContinue | Select-Object -First 400 | ForEach-Object { Write-Output $_.Line }
}

Write-Output ""
Write-Output "=== bridge.stderr.log (full, small file) ==="
if (Test-Path $stderr) {
    Get-Content $stderr -ErrorAction SilentlyContinue
}
