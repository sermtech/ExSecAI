$ErrorActionPreference = 'Continue'
$start = (Get-Date).AddDays(-10)

Write-Output "=== Application log: node.exe / Application Error (1000), Hang (1002), WER (1001) mentioning node, last 10 days ==="
$app = Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000,1001,1002; StartTime=$start} -ErrorAction SilentlyContinue |
    Where-Object { $_.Message -match 'node' }
Write-Output "Count: $($app.Count)"
foreach ($e in $app) {
    Write-Output "----- $($e.TimeCreated) Id=$($e.Id) ProviderName=$($e.ProviderName) -----"
    Write-Output $e.Message
    Write-Output ""
}

Write-Output ""
Write-Output "=== System log: Service Control Manager timeouts/errors, last 10 days ==="
$scm = Get-WinEvent -FilterHashtable @{LogName='System'; ProviderName='Service Control Manager'; StartTime=$start} -ErrorAction SilentlyContinue |
    Where-Object { $_.LevelDisplayName -in @('Error','Warning') }
Write-Output "Count: $($scm.Count)"
foreach ($e in $scm) {
    Write-Output "----- $($e.TimeCreated) Id=$($e.Id) Level=$($e.LevelDisplayName) -----"
    Write-Output $e.Message
    Write-Output ""
}
