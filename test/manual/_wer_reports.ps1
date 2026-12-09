$ErrorActionPreference = 'Continue'

Write-Output "=== %LOCALAPPDATA%\CrashDumps ==="
$cd = "$env:LOCALAPPDATA\CrashDumps"
if (Test-Path $cd) {
    Get-ChildItem $cd -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object Name, Length, LastWriteTime | Format-Table -AutoSize | Out-String -Width 300
} else {
    Write-Output "Path does not exist: $cd"
}

Write-Output ""
Write-Output "=== ProgramData WER ReportArchive ==="
$ra = "$env:PROGRAMDATA\Microsoft\Windows\WER\ReportArchive"
if (Test-Path $ra) {
    Get-ChildItem $ra -Directory -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 40 Name, LastWriteTime | Format-Table -AutoSize | Out-String -Width 300
} else {
    Write-Output "Path does not exist: $ra"
}

Write-Output ""
Write-Output "=== ProgramData WER ReportQueue ==="
$rq = "$env:PROGRAMDATA\Microsoft\Windows\WER\ReportQueue"
if (Test-Path $rq) {
    Get-ChildItem $rq -Directory -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 40 Name, LastWriteTime | Format-Table -AutoSize | Out-String -Width 300
} else {
    Write-Output "Path does not exist: $rq"
}

Write-Output ""
Write-Output "=== Searching WER dirs for python-related reports (dir names or .wer content) ==="
foreach ($base in @($ra, $rq)) {
    if (Test-Path $base) {
        $dirs = Get-ChildItem $base -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'python' }
        foreach ($d in $dirs) {
            Write-Output "MATCH DIR: $($d.FullName)  LastWriteTime=$($d.LastWriteTime)"
            Get-ChildItem $d.FullName -ErrorAction SilentlyContinue | ForEach-Object { Write-Output "   $($_.Name)" }
        }
    }
}

Write-Output ""
Write-Output "=== Scanning .wer files (all dirs, last 10 days) for 'python' CommandLine ==="
foreach ($base in @($ra, $rq)) {
    if (Test-Path $base) {
        $werFiles = Get-ChildItem $base -Recurse -Filter '*.wer' -ErrorAction SilentlyContinue |
            Where-Object { $_.LastWriteTime -gt (Get-Date).AddDays(-10) }
        foreach ($f in $werFiles) {
            $content = Get-Content $f.FullName -ErrorAction SilentlyContinue -Raw
            if ($content -match 'python') {
                Write-Output "----- $($f.FullName) ($($f.LastWriteTime)) -----"
                Write-Output $content
                Write-Output ""
            }
        }
    }
}
