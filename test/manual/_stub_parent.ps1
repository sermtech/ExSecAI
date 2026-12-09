$ErrorActionPreference = 'Continue'

Write-Output "=== Native messaging host registrations (HKCU, all browsers) ==="
$bases = @(
    'HKCU:\Software\Google\Chrome\NativeMessagingHosts',
    'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts',
    'HKCU:\Software\Chromium\NativeMessagingHosts',
    'HKLM:\SOFTWARE\Google\Chrome\NativeMessagingHosts',
    'HKLM:\SOFTWARE\Microsoft\Edge\NativeMessagingHosts',
    'HKLM:\SOFTWARE\WOW6432Node\Google\Chrome\NativeMessagingHosts'
)
foreach ($b in $bases) {
    Write-Output "--- $b ---"
    if (Test-Path $b) {
        Get-ChildItem $b -ErrorAction SilentlyContinue | ForEach-Object {
            $name = $_.PSChildName
            $val = (Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue).'(default)'
            Write-Output "  $name -> $val"
            if ($val -and (Test-Path $val)) {
                Write-Output "    manifest content:"
                Get-Content $val -ErrorAction SilentlyContinue | ForEach-Object { Write-Output "      $_" }
            }
        }
    } else {
        Write-Output "NOT FOUND"
    }
}

Write-Output ""
Write-Output "=== smart-crawler bridge.log (per project CLAUDE.md, at %LOCALAPPDATA%\smartcrawler\logs\bridge.log) ==="
$bl = "$env:LOCALAPPDATA\smartcrawler\logs\bridge.log"
if (Test-Path $bl) {
    $item = Get-Item $bl
    Write-Output "Size=$($item.Length) LastWriteTime=$($item.LastWriteTime)"
    Write-Output "--- Last 100 lines ---"
    Get-Content $bl -Tail 100 -ErrorAction SilentlyContinue
} else {
    Write-Output "NOT FOUND at $bl"
    Write-Output "Searching for any smartcrawler / smart-crawler logs dirs..."
    Get-ChildItem "$env:LOCALAPPDATA" -Directory -Filter '*smart*' -ErrorAction SilentlyContinue | Select-Object FullName
}

Write-Output ""
Write-Output "=== Currently running chrome/msedge/node processes (READ-ONLY LIST, not touching) ==="
Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match 'chrome|msedge|node|python' } |
    Select-Object ProcessName, Id, StartTime, @{N='Handles';E={$_.HandleCount}} | Sort-Object ProcessName | Format-Table -AutoSize
