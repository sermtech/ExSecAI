$ErrorActionPreference = 'Continue'

$f = "D:\ExSecAI-Data\MEMORY\events.jsonl"
if (Test-Path $f) {
    $item = Get-Item $f
    Write-Output "events.jsonl: Size=$($item.Length) bytes  LastWriteTime=$($item.LastWriteTime)  Created=$($item.CreationTime)"
    Write-Output "Line count (approx):"
    (Get-Content $f -ErrorAction SilentlyContinue | Measure-Object -Line).Lines
} else {
    Write-Output "events.jsonl NOT FOUND at $f"
}

Write-Output ""
$f2 = "D:\ExSecAI-Data\MEMORY\daily_cost.json"
if (Test-Path $f2) {
    $item2 = Get-Item $f2
    Write-Output "daily_cost.json: Size=$($item2.Length) bytes  LastWriteTime=$($item2.LastWriteTime)  Created=$($item2.CreationTime)"
} else {
    Write-Output "daily_cost.json NOT FOUND at $f2"
}

Write-Output ""
Write-Output "=== Search for other daily_cost / events.jsonl matches elsewhere ==="
Get-ChildItem "D:\ExSecAI-Data" -Recurse -Filter 'events.jsonl' -ErrorAction SilentlyContinue -Depth 4 | Select-Object FullName, Length, LastWriteTime
Get-ChildItem "D:\ExSecAI-Data" -Recurse -Filter 'daily_cost.json' -ErrorAction SilentlyContinue -Depth 4 | Select-Object FullName, Length, LastWriteTime
