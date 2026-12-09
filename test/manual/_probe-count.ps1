# Read-only sizing probe for the live data root's MEMORY tree.
$ErrorActionPreference = 'SilentlyContinue'
$root = $args[0]
$files = Get-ChildItem -Recurse -Force -File $root
$dirs  = Get-ChildItem -Recurse -Force -Directory $root
$sum   = ($files | Measure-Object -Property Length -Sum).Sum
Write-Output ("path  = " + $root)
Write-Output ("files = " + $files.Count)
Write-Output ("dirs  = " + $dirs.Count)
Write-Output ("bytes = " + $sum)
Write-Output "--- top-level ---"
Get-ChildItem -Force $root | ForEach-Object {
  $n = (Get-ChildItem -Recurse -Force -File $_.FullName | Measure-Object).Count
  Write-Output ("  " + $_.Name + "  files=" + $n)
}
