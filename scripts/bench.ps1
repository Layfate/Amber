# Start-up and memory benchmark on Windows: Amber vs Windows Notepad vs VS Code.
#
#   npm run dist                      # or: npx tauri build --no-bundle
#   powershell -ExecutionPolicy Bypass -File scripts/bench.ps1 [-Runs 5] [-Amber path\to\amber.exe]
#
# Start-up = from starting the process until a visible top-level window (at least 300x200) appears.
#            Amber creates its window hidden and shows it once the notes list has loaded.
# Memory   = after 5 s idle, summed over the app's whole process tree: private working set
#            (Task Manager's "Memory" column) and committed private bytes.
# Each app gets one warm-up launch, then -Runs measured launches. Close Notepad and VS Code first;
# an app that is already open is skipped. Amber uses a throwaway settings folder (AMBER_DATA_DIR),
# so it opens your usual notes folder; VS Code uses a throwaway profile with extensions disabled.
param(
    [int]$Runs = 5,
    [string]$Amber = (Join-Path $PSScriptRoot '..\target\release\amber.exe'),
    [string]$Code = "$env:LOCALAPPDATA\Programs\Microsoft VS Code\Code.exe"
)
$ErrorActionPreference = 'Stop'
$tmp = Join-Path ([IO.Path]::GetTempPath()) 'amber-bench'
New-Item -ItemType Directory -Force $tmp | Out-Null
function Get-Tree([int]$rootId) {
    $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, PrivatePageCount, Name
    $ids = New-Object System.Collections.Generic.List[int]; $ids.Add($rootId)
    for ($i = 0; $i -lt $ids.Count; $i++) {
        foreach ($p in $all) { if ($p.ParentProcessId -eq $ids[$i] -and -not $ids.Contains([int]$p.ProcessId)) { $ids.Add([int]$p.ProcessId) } }
    }
    $all | Where-Object { $ids.Contains([int]$_.ProcessId) }
}
function Measure-Tree([int]$rootId) {
    $tree = @(Get-Tree $rootId)
    $ids = $tree.ProcessId
    $perf = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $ids -contains [int]$_.IDProcess }
    [pscustomobject]@{
        procs = $tree.Count
        privateWsMB = [math]::Round((($perf | Measure-Object WorkingSetPrivate -Sum).Sum) / 1MB, 1)
        commitMB = [math]::Round((($tree | Measure-Object PrivatePageCount -Sum).Sum) / 1MB, 1)
    }
}
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class Win {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int s);
  struct RECT { public int L, T, R, B; }
  // A visible, not cloaked, top-level window of the process that is at least 300x200.
  public static bool HasWindow(uint pid) {
    bool found = false;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != pid || !IsWindowVisible(h)) return true;
      int cloaked; DwmGetWindowAttribute(h, 14, out cloaked, 4);
      RECT r; GetWindowRect(h, out r);
      if (cloaked == 0 && r.R - r.L >= 300 && r.B - r.T >= 200) { found = true; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
function Wait-Window($getProc, [System.Diagnostics.Stopwatch]$sw) {
    while ($sw.ElapsedMilliseconds -lt 30000) {
        $p = & $getProc
        if ($p -and [Win]::HasWindow([uint32]$p.Id)) { return $p }
        Start-Sleep -Milliseconds 5
    }
    throw 'window never appeared'
}
function Stop-Tree([int]$rootId) {
    $ids = @(Get-Tree $rootId).ProcessId
    foreach ($i in $ids) { try { Stop-Process -Id $i -Force -ErrorAction Stop } catch {} }
    Start-Sleep -Milliseconds 1500
}

$results = [ordered]@{}
$apps = [ordered]@{
    Amber = {
        $env:AMBER_DATA_DIR = Join-Path $tmp 'amber-data'
        $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $tmp 'amber-webview'
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $p = Start-Process $Amber -PassThru
        $q = Wait-Window { $p } $sw
        Remove-Item Env:AMBER_DATA_DIR, Env:WEBVIEW2_USER_DATA_FOLDER
        @($sw.ElapsedMilliseconds, $p.Id)
    }
    Notepad = {
        $before = @(Get-Process Notepad -ErrorAction SilentlyContinue).Id
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        Start-Process notepad.exe | Out-Null
        $q = Wait-Window { Get-Process Notepad -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id } | Select-Object -First 1 } $sw
        @($sw.ElapsedMilliseconds, $q.Id)
    }
    'VS Code' = {
        $ud = Join-Path $tmp 'vscode'
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $p = Start-Process $Code -ArgumentList "--user-data-dir `"$ud\data`" --extensions-dir `"$ud\ext`" --disable-extensions --new-window --skip-welcome --skip-release-notes --disable-workspace-trust" -PassThru
        $q = Wait-Window { $p } $sw
        @($sw.ElapsedMilliseconds, $p.Id)
    }
}
if (Get-Process Notepad -ErrorAction SilentlyContinue) { Write-Host 'Notepad is already open; skipping it.'; $apps.Remove('Notepad') }
if (-not (Test-Path $Code)) { $apps.Remove('VS Code') }
elseif (Get-Process Code -ErrorAction SilentlyContinue) { Write-Host 'VS Code is already open; skipping it.'; $apps.Remove('VS Code') }

foreach ($name in $apps.Keys) {
    # one warm-up run so every app starts from the same (warm) disk cache
    $w = & $apps[$name]; Start-Sleep 3; Stop-Tree $w[1]
    $rows = @()
    for ($r = 1; $r -le $Runs; $r++) {
        $res = & $apps[$name]
        Start-Sleep -Seconds 5
        $m = Measure-Tree $res[1]
        $rows += [pscustomobject]@{ startMs = $res[0]; privateWsMB = $m.privateWsMB; commitMB = $m.commitMB; procs = $m.procs }
        Write-Host ("{0} run {1}: {2} ms, {3} MB private WS, {4} MB commit, {5} processes" -f $name, $r, $res[0], $m.privateWsMB, $m.commitMB, $m.procs)
        Stop-Tree $res[1]
    }
    $results[$name] = $rows
}
Write-Host ''
Write-Host 'Medians:'
foreach ($name in $results.Keys) {
    $r = $results[$name]
    $med = { param($xs) $s = @($xs | Sort-Object); $s[[int][math]::Floor($s.Count / 2)] }
    Write-Host ("  {0,-8} start-up {1} ms, memory {2} MB, committed {3} MB" -f $name, (& $med $r.startMs), (& $med $r.privateWsMB), (& $med $r.commitMB))
}
