$ErrorActionPreference = 'Continue'

Write-Output "=== LOCALAPPDATA claude/anthropic dirs ==="
Get-ChildItem -LiteralPath $env:LOCALAPPDATA -Force -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match 'claude|anthropic' } |
    Select-Object Name, LastWriteTime | Format-Table -AutoSize

Write-Output "=== USERPROFILE .claude dir contents (top level) ==="
Get-ChildItem -LiteralPath "$env:USERPROFILE\.claude" -Force -ErrorAction SilentlyContinue |
    Select-Object Name, LastWriteTime | Format-Table -AutoSize

Write-Output "=== USERPROFILE .claude\projects (session transcripts), dirs with mtimes ==="
Get-ChildItem -LiteralPath "$env:USERPROFILE\.claude\projects" -Force -Directory -ErrorAction SilentlyContinue |
    Select-Object Name, LastWriteTime | Sort-Object LastWriteTime -Descending | Select-Object -First 30 | Format-Table -AutoSize

Write-Output "=== Count of .jsonl session transcript files per day (mtime), across all projects ==="
Get-ChildItem -LiteralPath "$env:USERPROFILE\.claude\projects" -Recurse -Force -File -Filter '*.jsonl' -ErrorAction SilentlyContinue |
    Group-Object { $_.LastWriteTime.ToString('yyyy-MM-dd') } | Sort-Object Name |
    Select-Object Name, Count | Format-Table -AutoSize

Write-Output "=== D:\ExSecAI-Data\.exsecai contents ==="
Get-ChildItem -LiteralPath 'D:\ExSecAI-Data\.exsecai' -Force -ErrorAction SilentlyContinue |
    Select-Object Name, LastWriteTime | Format-Table -AutoSize

Write-Output "=== D:\ExSecAI-Data\TMP contents (top level) ==="
Get-ChildItem -LiteralPath 'D:\ExSecAI-Data\TMP' -Force -ErrorAction SilentlyContinue |
    Select-Object Name, LastWriteTime | Format-Table -AutoSize

Write-Output "=== Windows Application event log: node.exe / dashboard crash-ish entries, last 7 days ==="
try {
    Get-WinEvent -FilterHashtable @{LogName='Application'; StartTime=(Get-Date).AddDays(-7)} -ErrorAction Stop |
        Where-Object { $_.Message -match 'node\.exe|claude\.exe' } |
        Select-Object TimeCreated, Id, LevelDisplayName, @{n='Msg';e={$_.Message.Substring(0,[Math]::Min(120,$_.Message.Length))}} |
        Select-Object -First 40 | Format-Table -AutoSize -Wrap
} catch {
    Write-Output "Get-WinEvent failed: $($_.Exception.Message)"
}

Write-Output "=== Currently running claude.exe / node.exe processes with start time and parent ==="
Get-CimInstance Win32_Process -Filter "Name='claude.exe' OR Name='node.exe'" -ErrorAction SilentlyContinue |
    Select-Object ProcessId, ParentProcessId, CreationDate, CommandLine |
    Sort-Object CreationDate | Format-Table -AutoSize -Wrap
