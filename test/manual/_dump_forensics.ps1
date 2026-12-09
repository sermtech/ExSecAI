$ErrorActionPreference = 'Continue'

Write-Output "=== Registry: WER LocalDumps config (who set this up to capture python.exe dumps) ==="
$keys = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\Windows Error Reporting\LocalDumps',
    'HKLM:\SOFTWARE\Microsoft\Windows\Windows Error Reporting\LocalDumps\python.exe',
    'HKCU:\SOFTWARE\Microsoft\Windows\Windows Error Reporting\LocalDumps',
    'HKCU:\SOFTWARE\Microsoft\Windows\Windows Error Reporting\LocalDumps\python.exe'
)
foreach ($k in $keys) {
    Write-Output "--- $k ---"
    if (Test-Path $k) {
        Get-ItemProperty -Path $k -ErrorAction SilentlyContinue | Format-List
    } else {
        Write-Output "NOT FOUND"
    }
}

Write-Output ""
Write-Output "=== Is Sysmon installed / operational log present? ==="
$sysmonLog = Get-WinEvent -ListLog 'Microsoft-Windows-Sysmon/Operational' -ErrorAction SilentlyContinue
if ($sysmonLog) {
    Write-Output "Sysmon log present. RecordCount=$($sysmonLog.RecordCount)"
} else {
    Write-Output "No Sysmon operational log found (not installed, or no access)."
}

Write-Output ""
Write-Output "=== Prefetch entries for PYTHON.EXE ==="
$pf = "$env:WINDIR\Prefetch"
if (Test-Path $pf) {
    Get-ChildItem $pf -Filter 'PYTHON.EXE*' -ErrorAction SilentlyContinue | Select-Object Name, LastWriteTime, Length | Format-Table -AutoSize
} else {
    Write-Output "No access to Prefetch dir"
}

Write-Output ""
Write-Output "=== CrashDumps folder: full listing with counts by hour ==="
$cd = "$env:LOCALAPPDATA\CrashDumps"
$dumps = Get-ChildItem $cd -Filter 'python.exe*.dmp' -ErrorAction SilentlyContinue
Write-Output "Total python dumps present: $($dumps.Count)"
$dumps | Sort-Object LastWriteTime | Select-Object Name, LastWriteTime | Format-Table -AutoSize

Write-Output ""
Write-Output "=== Extracting readable strings from newest python dump (looking for cmdline / script paths) ==="
$newest = $dumps | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($newest) {
    Write-Output "Analyzing: $($newest.FullName)"
    $bytes = [System.IO.File]::ReadAllBytes($newest.FullName)
    # Extract ASCII strings length >= 6
    $text = [System.Text.Encoding]::ASCII.GetString($bytes)
    $asciiMatches = [regex]::Matches($text, '[\x20-\x7E]{6,}')
    # Extract UTF-16LE strings (common in Windows minidumps for paths/cmdline)
    $textU = [System.Text.Encoding]::Unicode.GetString($bytes)
    $uniMatches = [regex]::Matches($textU, '[\x20-\x7E]{6,}')

    $interesting = @()
    foreach ($m in $asciiMatches) { $interesting += $m.Value }
    foreach ($m in $uniMatches) { $interesting += $m.Value }

    $interesting = $interesting | Sort-Object -Unique

    Write-Output "Total unique candidate strings: $($interesting.Count)"
    Write-Output ""
    Write-Output "--- Strings matching .py / qwen / skills / multiprocessing / cmdline patterns ---"
    $interesting | Where-Object {
        $_ -match '\.py"?$' -or $_ -match 'qwen' -or $_ -match 'skills' -or $_ -match 'multiprocessing' -or
        $_ -match 'uv\.exe' -or $_ -match '-m ' -or $_ -match 'argv' -or $_ -match '\-\-' -or
        $_ -match 'exsecai' -or $_ -match 'dashboard' -or $_ -match 'spawn'
    } | Select-Object -First 200
} else {
    Write-Output "No dump files found"
}
