$ErrorActionPreference='SilentlyContinue'
"=== LocalSessionManager session events, last 5 days (21 logon,22 shell,23 logoff,24 disc,25 reconn,39/40 disc-by) ==="
Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-TerminalServices-LocalSessionManager/Operational'; StartTime=(Get-Date).AddDays(-5)} -MaxEvents 400 |
  Where-Object { $_.Id -in 21,22,23,24,25,39,40,41,42 } |
  ForEach-Object { "{0:yyyy-MM-dd HH:mm:ss} id={1} {2}" -f $_.TimeCreated, $_.Id, (($_.Message -split "`n")[0]).Trim() } | Select-Object -First 120
"=== System log Error/Critical, last 5 days ==="
Get-WinEvent -FilterHashtable @{LogName='System'; Level=1,2; StartTime=(Get-Date).AddDays(-5)} -MaxEvents 60 |
  ForEach-Object { "{0:yyyy-MM-dd HH:mm:ss} id={1} src={2} :: {3}" -f $_.TimeCreated, $_.Id, $_.ProviderName, (($_.Message -split "`n")[0]).Trim().Substring(0,[Math]::Min(120,(($_.Message -split "`n")[0]).Trim().Length)) }
"=== Kernel-Power 41 / 6008 / 1074 (reboots), last 7 days ==="
Get-WinEvent -FilterHashtable @{LogName='System'; Id=41,6008,1074,6005,6006; StartTime=(Get-Date).AddDays(-7)} -MaxEvents 30 |
  ForEach-Object { "{0:yyyy-MM-dd HH:mm:ss} id={1} src={2}" -f $_.TimeCreated, $_.Id, $_.ProviderName }
"=== Application log Error, last 5 days (dwm/explorer/LogonUI/winlogon/ntdll only) ==="
Get-WinEvent -FilterHashtable @{LogName='Application'; Level=1,2; StartTime=(Get-Date).AddDays(-5)} -MaxEvents 200 |
  Where-Object { $_.Message -match 'dwm|explorer|LogonUI|winlogon|csrss|rdpclip|ntdll|win32k|Desktop Window' } |
  ForEach-Object { "{0:yyyy-MM-dd HH:mm:ss} id={1} src={2} :: {3}" -f $_.TimeCreated, $_.Id, $_.ProviderName, (($_.Message -split "`n")[0]).Trim().Substring(0,[Math]::Min(140,(($_.Message -split "`n")[0]).Trim().Length)) } | Select-Object -First 30
"=== uptime ==="
(Get-Date) - (Get-CimInstance Win32_OperatingSystem).LastBootUpTime | ForEach-Object { "boot was {0:N1} hours ago" -f $_.TotalHours }
