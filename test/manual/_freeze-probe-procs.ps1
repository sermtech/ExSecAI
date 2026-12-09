$ErrorActionPreference='SilentlyContinue'
"=== node processes with command lines ==="
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ForEach-Object {
  $p = Get-Process -Id $_.ProcessId
  $pp = $_.ParentProcessId
  $parent = (Get-CimInstance Win32_Process -Filter "ProcessId=$pp").Name
  $cl = $_.CommandLine
  if ($cl.Length -gt 140) { $cl = $cl.Substring(0,140) }
  "{0,7} handles={1,7} ws={2,6}MB parent={3} :: {4}" -f $_.ProcessId, $p.HandleCount, [int]($p.WorkingSet64/1MB), $parent, $cl
}
"=== claude.exe processes ==="
Get-Process claude | ForEach-Object { "{0,7} handles={1}" -f $_.Id, $_.HandleCount }
"=== system totals ==="
$all = Get-Process
"processes={0} handles={1}" -f $all.Count, ($all | Measure-Object HandleCount -Sum).Sum
$os = Get-CimInstance Win32_OperatingSystem
"free RAM MB={0} total MB={1}" -f [int]($os.FreePhysicalMemory/1KB), [int]($os.TotalVisibleMemorySize/1KB)
$c = Get-Counter '\Memory\Pool Nonpaged Bytes','\Memory\Pool Paged Bytes','\Memory\System Driver Total Bytes' 
$c.CounterSamples | ForEach-Object { "{0} = {1} MB" -f $_.Path.Split('\')[-1], [int]($_.CookedValue/1MB) }
"=== sessions ==="
query session 2>&1
"=== Resource-Exhaustion-Detector events last 7 days ==="
Get-WinEvent -FilterHashtable @{LogName='System'; ProviderName='Microsoft-Windows-Resource-Exhaustion-Detector'; StartTime=(Get-Date).AddDays(-7)} -MaxEvents 10 | ForEach-Object { "{0} id={1} {2}" -f $_.TimeCreated, $_.Id, ($_.Message -replace "`r`n"," " ).Substring(0,[Math]::Min(300,$_.Message.Length)) }
"=== pool/srv events 2019/2020/2017 last 7 days ==="
Get-WinEvent -FilterHashtable @{LogName='System'; Id=2019,2020,2017; StartTime=(Get-Date).AddDays(-7)} -MaxEvents 10 | ForEach-Object { "{0} id={1}" -f $_.TimeCreated, $_.Id }
