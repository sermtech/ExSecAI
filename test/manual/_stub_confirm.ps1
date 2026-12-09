$ErrorActionPreference = 'Continue'

Write-Output "=== Is EXSECAI_DATA_DIR a persistent User/Machine env var (ambient) or per-process only? ==="
$u = [Environment]::GetEnvironmentVariable('EXSECAI_DATA_DIR','User')
$m = [Environment]::GetEnvironmentVariable('EXSECAI_DATA_DIR','Machine')
$p = [Environment]::GetEnvironmentVariable('EXSECAI_DATA_DIR','Process')
Write-Output "User scope:    [$u]"
Write-Output "Machine scope: [$m]"
Write-Output "Process scope (this shell): [$p]"

Write-Output ""
Write-Output "=== Checking all 8 python crash dumps for the same command line / env, and exception context ==="
$cd = "$env:LOCALAPPDATA\CrashDumps"
$dumps = Get-ChildItem $cd -Filter 'python.exe*.dmp' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime
foreach ($d in $dumps) {
    Write-Output "----- $($d.Name)  $($d.LastWriteTime) -----"
    $bytes = [System.IO.File]::ReadAllBytes($d.FullName)
    $textU = [System.Text.Encoding]::Unicode.GetString($bytes)
    $uniMatches = [regex]::Matches($textU, '[\x20-\x7E]{8,}') | ForEach-Object { $_.Value } | Sort-Object -Unique
    $cmdline = $uniMatches | Where-Object { $_ -match 'stub\.py' -or $_ -match 'python\.exe.*-X' }
    $envdir = $uniMatches | Where-Object { $_ -match 'EXSECAI_DATA_DIR' }
    Write-Output "CmdLine-like: $($cmdline -join ' | ')"
    Write-Output "EnvVar: $($envdir -join ' | ')"
}

Write-Output ""
Write-Output "=== Full timestamp list of all python.exe Application-Error 1000 events on 2026-09-16 (to check ~90s cadence) ==="
$events = Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000; StartTime='2026-09-16T00:00:00'; EndTime='2026-09-17T00:00:00'} -ErrorAction SilentlyContinue |
    Where-Object { $_.Message -match 'python.exe' }
Write-Output "Count: $($events.Count)"
$events | Sort-Object TimeCreated | ForEach-Object { Write-Output $_.TimeCreated }

Write-Output ""
Write-Output "=== Check if native_host stub.py or smart-crawler server references EXSECAI_DATA_DIR in source (would explain inheritance) ==="
