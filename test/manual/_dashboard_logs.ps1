$ErrorActionPreference = 'Continue'

function ShowFileTail($path, $lines=40) {
    if (Test-Path $path) {
        $item = Get-Item $path
        Write-Output "FOUND: $path  Size=$($item.Length)  LastWriteTime=$($item.LastWriteTime)"
        Write-Output "--- last $lines lines ---"
        Get-Content $path -Tail $lines -ErrorAction SilentlyContinue
        Write-Output ""
    } else {
        Write-Output "NOT FOUND: $path"
    }
}

Write-Output "=== D:\ExSecAI-Data\_output ==="
if (Test-Path "D:\ExSecAI-Data\_output") {
    Get-ChildItem "D:\ExSecAI-Data\_output" -ErrorAction SilentlyContinue | Select-Object Name, LastWriteTime, Length | Format-Table -AutoSize
} else { Write-Output "NOT FOUND" }

Write-Output ""
Write-Output "=== D:\ExSecAI-Data\MEMORY\announcements ==="
if (Test-Path "D:\ExSecAI-Data\MEMORY\announcements") {
    Get-ChildItem "D:\ExSecAI-Data\MEMORY\announcements" -ErrorAction SilentlyContinue | Select-Object Name, LastWriteTime, Length | Format-Table -AutoSize
} else { Write-Output "NOT FOUND" }

Write-Output ""
Write-Output "=== logs/ dirs search under D:\ExSecAI-Data ==="
Get-ChildItem "D:\ExSecAI-Data" -Recurse -Directory -Filter 'logs' -ErrorAction SilentlyContinue -Depth 3 | Select-Object FullName

Write-Output ""
Write-Output "=== logs/ dirs search under E:\PROJECTS\exsecai ==="
Get-ChildItem "E:\PROJECTS\exsecai" -Recurse -Directory -Filter 'logs' -ErrorAction SilentlyContinue -Depth 3 | Select-Object FullName

Write-Output ""
Write-Output "=== %LOCALAPPDATA%\exsecai* ==="
Get-ChildItem "$env:LOCALAPPDATA" -Directory -Filter 'exsecai*' -ErrorAction SilentlyContinue | Select-Object FullName, LastWriteTime

Write-Output ""
Write-Output "=== E:\PROJECTS\exsecai\TMP ==="
if (Test-Path "E:\PROJECTS\exsecai\TMP") {
    Get-ChildItem "E:\PROJECTS\exsecai\TMP" -ErrorAction SilentlyContinue | Select-Object Name, LastWriteTime, Length | Format-Table -AutoSize
} else { Write-Output "NOT FOUND" }

Write-Output ""
Write-Output "=== dead-letter.jsonl ==="
ShowFileTail "D:\ExSecAI-Data\MEMORY\dead-letter.jsonl" 40

Write-Output ""
Write-Output "=== events.jsonl (tail 40) ==="
ShowFileTail "D:\ExSecAI-Data\MEMORY\events.jsonl" 40
