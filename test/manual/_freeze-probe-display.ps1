$ErrorActionPreference='SilentlyContinue'
"=== UMDF driver crashes (10110/10111) last 45 days ==="
Get-WinEvent -FilterHashtable @{LogName='System'; Id=10110,10111; StartTime=(Get-Date).AddDays(-45)} -MaxEvents 40 | ForEach-Object { "{0:yyyy-MM-dd HH:mm:ss} id={1} :: {2}" -f $_.TimeCreated, $_.Id, (($_.Message -split "`n")[0]).Trim().Substring(0,[Math]::Min(110,(($_.Message -split "`n")[0]).Trim().Length)) }
"=== CaptureService / explorer / WUDFHost / dwm crashes+hangs, Application log, last 30 days ==="
Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000,1002; StartTime=(Get-Date).AddDays(-30)} -MaxEvents 300 | ForEach-Object {
  $first = (($_.Message -split "`n")[0]).Trim()
  "{0:yyyy-MM-dd HH:mm:ss} id={1} :: {2}" -f $_.TimeCreated, $_.Id, $first.Substring(0,[Math]::Min(120,$first.Length))
} | Select-Object -First 60
"=== SCM 7031/7034 (services died) last 30 days ==="
Get-WinEvent -FilterHashtable @{LogName='System'; Id=7031,7034; StartTime=(Get-Date).AddDays(-30)} -MaxEvents 40 | ForEach-Object { "{0:yyyy-MM-dd HH:mm:ss} id={1} :: {2}" -f $_.TimeCreated, $_.Id, (($_.Message -split "`n")[0]).Trim().Substring(0,[Math]::Min(100,(($_.Message -split "`n")[0]).Trim().Length)) }
"=== DCOM 10010 for E12CFF52 first/last occurrence and count, last 45 days ==="
$e = Get-WinEvent -FilterHashtable @{LogName='System'; Id=10010; StartTime=(Get-Date).AddDays(-45)} -MaxEvents 2000 | Where-Object { $_.Message -match 'E12CFF52' }
"count={0} first={1:yyyy-MM-dd HH:mm} last={2:yyyy-MM-dd HH:mm}" -f $e.Count, ($e | Select-Object -Last 1).TimeCreated, ($e | Select-Object -First 1).TimeCreated
$e | Group-Object { $_.TimeCreated.ToString('yyyy-MM-dd') } | ForEach-Object { "  {0}: {1}" -f $_.Name, $_.Count }
"=== CLSID E12CFF52 identity ==="
(Get-ItemProperty 'Registry::HKEY_CLASSES_ROOT\CLSID\{E12CFF52-A866-4C77-9A90-F570A7AA2C6B}').'(default)'
(Get-ItemProperty 'Registry::HKEY_CLASSES_ROOT\CLSID\{E12CFF52-A866-4C77-9A90-F570A7AA2C6B}').AppID
(Get-ItemProperty 'Registry::HKEY_CLASSES_ROOT\CLSID\{E12CFF52-A866-4C77-9A90-F570A7AA2C6B}\LocalServer32').'(default)'
"=== who holds screen capture right now (WUDFHost / CaptureService / graphics capture users) ==="
Get-Process WUDFHost,dwm,LogonUI,winlogon,rdpclip | ForEach-Object { "{0,-10} pid={1,6} session={2} handles={3}" -f $_.Name, $_.Id, $_.SessionId, $_.HandleCount }
Get-Service | Where-Object { $_.Name -like 'CaptureService*' } | ForEach-Object { "{0} {1}" -f $_.Name, $_.Status }
"=== python / butler-like processes in the session ==="
Get-CimInstance Win32_Process -Filter "Name='python.exe' or Name='pythonw.exe' or Name='ffmpeg.exe'" | ForEach-Object { $cl=$_.CommandLine; if($cl.Length -gt 120){$cl=$cl.Substring(0,120)}; "{0,7} {1}" -f $_.ProcessId, $cl }
