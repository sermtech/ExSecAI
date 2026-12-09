$ErrorActionPreference = 'Continue'

Write-Output "=== Python.exe 1000/1002 crash counts per day, last 10 days ==="
for ($d = 9; $d -le 17; $d++) {
    $day = "2026-09-{0:D2}" -f $d
    $start = "${day}T00:00:00"
    $end = "${day}T23:59:59"
    $c = Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000,1002; StartTime=$start; EndTime=$end} -ErrorAction SilentlyContinue |
        Where-Object { $_.Message -match 'python' }
    Write-Output "$day : $($c.Count) python crash/hang events"
}

Write-Output ""
Write-Output "=== Any python.exe 1000/1002 events TODAY (2026-09-17)? ==="
$today = Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000,1002; StartTime='2026-09-17T00:00:00'} -ErrorAction SilentlyContinue |
    Where-Object { $_.Message -match 'python' }
Write-Output "Count today: $($today.Count)"
$today | Sort-Object TimeCreated | ForEach-Object { Write-Output "$($_.TimeCreated) Id=$($_.Id)" }

Write-Output ""
Write-Output "=== Process lifetime: convert ProcessCreationTime filetime vs crash TimeCreated for a few samples ==="
# From earlier XML: ProcessId 0xaa94, ProcessCreationTime 0x1dd4639916b0169, crash at 2026-09-17T00:19:20.1684693Z (UTC)
$samples = @(
    @{ Hex='0x1dd4639916b0169'; CrashUtc='2026-09-17T00:19:20.1684693Z' },
    @{ Hex='0x1dd4638c10df443'; CrashUtc='2026-09-17T00:14:34.0896823Z' },
    @{ Hex='0x1dd46383df80184'; CrashUtc='2026-09-17T00:06:29.5196924Z' }
)
foreach ($s in $samples) {
    $ft = [Convert]::ToInt64($s.Hex, 16)
    $created = [DateTime]::FromFileTimeUtc($ft)
    $crash = [DateTime]::Parse($s.CrashUtc).ToUniversalTime()
    $lifetime = $crash - $created
    Write-Output "Created(UTC)=$created  Crashed(UTC)=$crash  Lifetime=$($lifetime.TotalSeconds) sec"
}

Write-Output ""
Write-Output "=== Is CrashDumps dir gaining NEW files today (2026-09-17)? ==="
$cd = "$env:LOCALAPPDATA\CrashDumps"
Get-ChildItem $cd -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -gt [datetime]'2026-09-17T00:00:00' } | Select-Object Name, LastWriteTime, Length
