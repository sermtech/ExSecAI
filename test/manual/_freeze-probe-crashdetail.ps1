$ErrorActionPreference='SilentlyContinue'
function Show($ev) { $m = $_.Message -replace "`r`n"," | "; "{0:yyyy-MM-dd HH:mm:ss} :: {1}" -f $ev.TimeCreated, $m.Substring(0,[Math]::Min(700,$m.Length)) }
"=== python.exe faults: distinct faulting paths/modules (last 10 days) ==="
Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000; StartTime=(Get-Date).AddDays(-10)} -MaxEvents 400 | Where-Object { $_.Message -match 'python.exe' } | ForEach-Object {
  $p = [regex]::Match($_.Message, 'Faulting application path: ([^\r\n]+)').Groups[1].Value
  $mod = [regex]::Match($_.Message, 'Faulting module name: ([^,\r\n]+)').Groups[1].Value
  $code = [regex]::Match($_.Message, 'Exception code: ([^\r\n]+)').Groups[1].Value
  "$p || $mod || $code"
} | Group-Object | Sort-Object Count -Descending | ForEach-Object { "  x{0} {1}" -f $_.Count, $_.Name }
"=== python.exe faults by day ==="
Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000; StartTime=(Get-Date).AddDays(-30)} -MaxEvents 2000 | Where-Object { $_.Message -match 'python.exe' } | Group-Object { $_.TimeCreated.ToString('yyyy-MM-dd') } | ForEach-Object { "  {0}: {1}" -f $_.Name, $_.Count }
"=== dwm.exe / explorer / CaptureService faults: full detail ==="
Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000; StartTime=(Get-Date).AddDays(-10)} -MaxEvents 400 | Where-Object { $_.Message -match 'dwm.exe|Explorer.EXE|CaptureService' } | ForEach-Object {
  $mod = [regex]::Match($_.Message, 'Faulting module name: ([^,\r\n]+)').Groups[1].Value
  $code = [regex]::Match($_.Message, 'Exception code: ([^\r\n]+)').Groups[1].Value
  $app = [regex]::Match($_.Message, 'Faulting application name: ([^,\r\n]+)').Groups[1].Value
  "{0:yyyy-MM-dd HH:mm:ss} {1} module={2} code={3}" -f $_.TimeCreated, $app, $mod, $code
}
"=== WUDFHost / Remote Display Adapter fault detail (last 10 days) ==="
Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000; StartTime=(Get-Date).AddDays(-10)} -MaxEvents 400 | Where-Object { $_.Message -match 'WUDFHost|RdpIdd|rdpidd' } | ForEach-Object {
  $mod = [regex]::Match($_.Message, 'Faulting module name: ([^,\r\n]+)').Groups[1].Value
  "{0:yyyy-MM-dd HH:mm:ss} module={1}" -f $_.TimeCreated, $mod
}
"=== CLSID search across hives ==="
foreach ($h in 'HKLM:\SOFTWARE\Classes\CLSID','HKLM:\SOFTWARE\Classes\WOW6432Node\CLSID','HKCU:\Software\Classes\CLSID','HKLM:\SOFTWARE\Classes\AppID','HKCU:\Software\Classes\AppID') {
  $k = Join-Path $h '{E12CFF52-A866-4C77-9A90-F570A7AA2C6B}'
  if (Test-Path $k) { "$k : " + ((Get-ItemProperty $k).'(default)') ; Get-ChildItem $k | ForEach-Object { "   sub " + $_.PSChildName + " = " + (Get-ItemProperty $_.PSPath).'(default)' } }
}
"=== pi-mcp-config on the live root ==="
$f = 'D:\ExSecAI-Data\.exsecai\pi-mcp-config.json'
if (Test-Path $f) { "mtime=" + (Get-Item $f).LastWriteTime; Get-Content $f } else { 'absent' }
"=== advanced-settings.json mtime ==="
(Get-Item 'D:\ExSecAI-Data\CONFIG\advanced-settings.json').LastWriteTime
