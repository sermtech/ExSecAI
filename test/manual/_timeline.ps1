$ErrorActionPreference = 'Continue'
$startT = [datetime]'2026-09-12T00:00:00'
$endT = [datetime]'2026-09-17T23:59:59'

$results = @()

# Application: 1000 (app error), 1001 (WER), 1002 (app hang)
$app = Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000,1001,1002; StartTime=$startT; EndTime=$endT} -ErrorAction SilentlyContinue
foreach ($e in $app) {
    $firstLine = ($e.Message -split "`n")[0]
    $results += [PSCustomObject]@{ Time=$e.TimeCreated; Log='Application'; Id=$e.Id; Provider=$e.ProviderName; Summary=$firstLine }
}

# System: Kernel-Power 41 / 6008 dirty shutdown, display driver (Display / nvlddmkm / TdrFailure), Resource-Exhaustion 2004
$sys = Get-WinEvent -FilterHashtable @{LogName='System'; Id=41,6008,2004,4101; StartTime=$startT; EndTime=$endT} -ErrorAction SilentlyContinue
foreach ($e in $sys) {
    $firstLine = ($e.Message -split "`n")[0]
    $results += [PSCustomObject]@{ Time=$e.TimeCreated; Log='System'; Id=$e.Id; Provider=$e.ProviderName; Summary=$firstLine }
}

# System: display/driver related providers, errors only
$disp = Get-WinEvent -FilterHashtable @{LogName='System'; StartTime=$startT; EndTime=$endT} -ErrorAction SilentlyContinue |
    Where-Object { $_.ProviderName -match 'Display|nvlddmkm|TermDD|RemoteConnectionManager|LocalSessionManager|Dwm' -and $_.LevelDisplayName -in @('Error','Warning','Critical') }
foreach ($e in $disp) {
    $firstLine = ($e.Message -split "`n")[0]
    $results += [PSCustomObject]@{ Time=$e.TimeCreated; Log='System'; Id=$e.Id; Provider=$e.ProviderName; Summary=$firstLine }
}

$sorted = $results | Sort-Object Time
Write-Output "Total events in timeline: $($sorted.Count)"
Write-Output ""
$sorted | Format-Table Time, Log, Id, Provider, Summary -AutoSize -Wrap | Out-String -Width 400
