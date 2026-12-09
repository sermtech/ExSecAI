$ErrorActionPreference = 'Continue'
$target = 'D:\ExSecAI-Data\MEMORY\nul'
$prefixed = '\\?\D:\ExSecAI-Data\MEMORY\nul'

Write-Output "=== Get-ChildItem (normal path) on MEMORY, filtered to nul ==="
Get-ChildItem -LiteralPath 'D:\ExSecAI-Data\MEMORY' -Force | Where-Object { $_.Name -eq 'nul' } |
    Select-Object Name, Attributes, Length, LastWriteTime, CreationTime, Mode | Format-List

Write-Output "=== Get-Item with \\?\ prefix ==="
try {
    $i = Get-Item -LiteralPath $prefixed -Force -ErrorAction Stop
    $i | Select-Object Name, Attributes, Length, LastWriteTime, CreationTime, Mode, PSIsContainer | Format-List
} catch {
    Write-Output "Get-Item \\?\ failed: $($_.Exception.Message)"
}

Write-Output "=== Get-ChildItem with \\?\ prefix, listing contents (if directory) ==="
try {
    $children = Get-ChildItem -LiteralPath $prefixed -Force -ErrorAction Stop
    $children | Select-Object Name, Attributes, Length, LastWriteTime | Format-Table -AutoSize
} catch {
    Write-Output "Get-ChildItem \\?\ children failed: $($_.Exception.Message)"
}

Write-Output "=== cmd.exe dir /a on the path (uses different reserved-name handling) ==="
cmd /c "dir /a `"D:\ExSecAI-Data\MEMORY\nul`"" 2>&1

Write-Output "=== fsutil reparsepoint query (is it a junction/symlink?) ==="
fsutil reparsepoint query $prefixed 2>&1

Write-Output "=== attrib ==="
cmd /c "attrib `"D:\ExSecAI-Data\MEMORY\nul`"" 2>&1
