$ErrorActionPreference='SilentlyContinue'
"=== parents of uv-cpython multiprocessing children ==="
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'cpython-3.13.5-windows-x86_64-none\python.exe' } | ForEach-Object {
  $pp = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.ParentProcessId)"
  $pcl = $pp.CommandLine; if ($pcl.Length -gt 110) { $pcl = $pcl.Substring(0,110) }
  "child {0} started={1:HH:mm:ss} parent={2} :: {3}" -f $_.ProcessId, $_.CreationDate, $_.ParentProcessId, $pcl
}
"=== butler daemons: start times, cwd guess ==="
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'butlerd|deskd' } | ForEach-Object { "{0} started={1:yyyy-MM-dd HH:mm:ss} handles={2} :: {3}" -f $_.ProcessId, $_.CreationDate, (Get-Process -Id $_.ProcessId).HandleCount, $_.CommandLine.Substring(0,[Math]::Min(100,$_.CommandLine.Length)) }
"=== size of .lancedb.old-20260729 ==="
$s = 0; [System.IO.Directory]::EnumerateFiles('D:\ExSecAI-Data\MEMORY\.lancedb.old-20260729','*','AllDirectories') | ForEach-Object { $s += (Get-Item -LiteralPath $_).Length }
"{0:N1} GB" -f ($s/1GB)
