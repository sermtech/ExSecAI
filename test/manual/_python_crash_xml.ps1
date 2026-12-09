$ErrorActionPreference = 'Continue'
Write-Output "=== Python crash events (Application log, Id 1000/1002, source containing python or Application Error/Hang) ==="
$events = Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000,1002} -MaxEvents 2000 -ErrorAction SilentlyContinue |
    Where-Object { $_.Message -match 'python' -or $_.Message -match 'uv' }

Write-Output "Total matching python-related 1000/1002 events found: $($events.Count)"
Write-Output ""

$i = 0
foreach ($e in $events) {
    $i++
    if ($i -gt 15) { break }
    Write-Output "----- Event $i : $($e.TimeCreated) Id=$($e.Id) -----"
    Write-Output $e.Message
    Write-Output ""
    Write-Output "--- Raw XML ---"
    Write-Output $e.ToXml()
    Write-Output ""
}

if ($events.Count -eq 0) {
    Write-Output "No python-matching 1000/1002 events found via message filter. Dumping all 1000/1002 events from 09-16 for manual inspection..."
    $all = Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000,1002; StartTime='2026-09-16T00:00:00'; EndTime='2026-09-17T00:00:00'} -ErrorAction SilentlyContinue
    Write-Output "Count: $($all.Count)"
    $j = 0
    foreach ($e in $all) {
        $j++
        if ($j -gt 10) { break }
        Write-Output "----- $($e.TimeCreated) Id=$($e.Id) -----"
        Write-Output $e.Message
        Write-Output ""
    }
}
