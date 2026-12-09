# Move the retired LanceDB store OUT of MEMORY/ into a quarantine on the same
# volume (a rename, so it is instant and reversible).
#
# MEMORY/ is "the files to index". A dead index renamed in place on 2026-07-29
# and left there is 107,725 files -- 90% of the tree -- that every scan walks and
# every watcher watched. The code now skips it by name; this moves it so nothing
# has to.
#
# Reversible: move the directory back and it is exactly as it was.
$ErrorActionPreference = 'Stop'

$src  = 'D:\ExSecAI-Data\MEMORY\.lancedb.old-20260729'
$dest = 'E:\_ExSecAI-memory-quarantine'

if (-not (Test-Path $src)) { Write-Output "already moved: $src not present"; exit 0 }

$before = (Get-ChildItem -Recurse -Force -File $src -ErrorAction SilentlyContinue)
$beforeCount = $before.Count
$beforeBytes = ($before | Measure-Object -Property Length -Sum).Sum
Write-Output ("source files = " + $beforeCount)
Write-Output ("source bytes = " + $beforeBytes)

$memBefore = (Get-ChildItem -Recurse -Force -File 'D:\ExSecAI-Data\MEMORY' -ErrorAction SilentlyContinue).Count
Write-Output ("MEMORY files before = " + $memBefore)

if (-not (Test-Path $dest)) { New-Item -ItemType Directory -Path $dest | Out-Null }

$target = Join-Path $dest '.lancedb.old-20260729'
if (Test-Path $target) { throw "refusing to overwrite an existing quarantine at $target" }

Move-Item -Path $src -Destination $target

$after = (Get-ChildItem -Recurse -Force -File $target -ErrorAction SilentlyContinue)
Write-Output ("moved files  = " + $after.Count)
$memAfter = (Get-ChildItem -Recurse -Force -File 'D:\ExSecAI-Data\MEMORY' -ErrorAction SilentlyContinue).Count
Write-Output ("MEMORY files after  = " + $memAfter)

if ($after.Count -ne $beforeCount) { throw "FILE COUNT MISMATCH: $beforeCount before, $($after.Count) after" }

$manifest = Join-Path $dest 'MANIFEST.txt'
@(
  "Quarantined by the memory-index watcher/compaction fix, 2026-09-17.",
  "",
  "WHAT: D:\ExSecAI-Data\MEMORY\.lancedb.old-20260729",
  "      A LanceDB store retired in place on 2026-07-29 and never moved out of",
  "      the directory whose purpose is 'files to index'.",
  "",
  ("files        = " + $beforeCount),
  ("bytes        = " + $beforeBytes),
  ("MEMORY files = " + $memBefore + " before, " + $memAfter + " after"),
  "",
  "WHY: chokidar registers one OS handle per watched filesystem entry (measured:",
  "     exactly 1.000). This directory alone put ~107,725 of them in every",
  "     process that opens the memory index. It was also walked by every",
  "     collectFiles scan for nothing -- it holds no .md or .csv.",
  "",
  "ROLLBACK: Move-Item this directory back to D:\ExSecAI-Data\MEMORY\ .",
  "          Nothing else changed. Delete this quarantine once confident."
) | Set-Content -Path $manifest -Encoding UTF8

Write-Output ("manifest     = " + $manifest)
Write-Output "OK"
