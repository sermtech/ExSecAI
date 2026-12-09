$ErrorActionPreference = 'Continue'
$start = (Get-Date).AddDays(-10)

Write-Output "=== Node exception 0xc0000409 (STATUS_STACK_BUFFER_OVERRUN / V8 abort) in Application log, last 10 days ==="
$app = Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000; StartTime=$start} -ErrorAction SilentlyContinue |
    Where-Object { $_.Message -match '0xc0000409' -or $_.Message -match 'node' }
Write-Output "Count matching node or 0xc0000409: $($app.Count)"
foreach ($e in $app) {
    Write-Output "----- $($e.TimeCreated) Id=$($e.Id) -----"
    Write-Output $e.Message
    Write-Output ""
}

Write-Output ""
Write-Output "=== Resource-Exhaustion-Detector events (System log, Id 2004), last 10 days ==="
$red = Get-WinEvent -FilterHashtable @{LogName='System'; ProviderName='Microsoft-Windows-Resource-Exhaustion-Detector'; StartTime=$start} -ErrorAction SilentlyContinue
Write-Output "Count: $($red.Count)"
foreach ($e in $red) {
    Write-Output "----- $($e.TimeCreated) Id=$($e.Id) -----"
    Write-Output $e.Message
    Write-Output ""
}

Write-Output ""
Write-Output "=== Any 'out of memory' / 'commit limit' mentions anywhere in Application/System logs, last 10 days ==="
foreach ($log in @('Application','System')) {
    $ev = Get-WinEvent -FilterHashtable @{LogName=$log; StartTime=$start} -ErrorAction SilentlyContinue |
        Where-Object { $_.Message -match 'out of memory' -or $_.Message -match 'commit limit' -or $_.Message -match 'low on memory' -or $_.Message -match 'low virtual memory' }
    Write-Output "$log matches: $($ev.Count)"
    foreach ($e in $ev) {
        Write-Output "----- $($e.TimeCreated) Log=$log Id=$($e.Id) -----"
        Write-Output $e.Message
        Write-Output ""
    }
}
