'use strict';

const { execFile } = require('node:child_process');

function buildFocusScript({ ownPid, dryRun }) {
  return String.raw`
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
$ownPid = ${Number(ownPid) || 0}
$dryRun = ${dryRun ? '$true' : '$false'}

Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class NekoFocusWin2 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int dwProcessId);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();

  private static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
  private static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);
  private const uint SWP_NOMOVE = 0x0002;
  private const uint SWP_NOSIZE = 0x0001;
  private const uint SWP_SHOWWINDOW = 0x0040;
  private const uint GW_OWNER = 4;

  public class WinCandidate {
    public IntPtr Hwnd;
    public uint Pid;
    public string Title;
    public bool Iconic;
    public long Area;
  }

  public static WinCandidate FindBestWindow(HashSet<uint> targetPids) {
    WinCandidate best = null;
    WinCandidate hiddenFallback = null;
    EnumWindows((hWnd, lParam) => {
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      if (!targetPids.Contains(pid)) return true;
      if (GetWindow(hWnd, GW_OWNER) != IntPtr.Zero) return true;

      var sb = new StringBuilder(512);
      GetWindowText(hWnd, sb, sb.Capacity);
      string title = sb.ToString().Trim();
      if (title.IndexOf("Antigravity Neko", StringComparison.OrdinalIgnoreCase) >= 0) return true;

      var cls = new StringBuilder(128);
      GetClassName(hWnd, cls, cls.Capacity);
      string className = cls.ToString();

      RECT r;
      long area = 0;
      if (GetWindowRect(hWnd, out r)) {
        long w = Math.Max(0, r.Right - r.Left);
        long h = Math.Max(0, r.Bottom - r.Top);
        area = w * h;
      }

      bool visible = IsWindowVisible(hWnd);
      bool iconic = IsIconic(hWnd);
      bool isChromeTop = className == "Chrome_WidgetWin_1";

      if (!visible && !iconic) {
        if (isChromeTop && area >= 40000 && (hiddenFallback == null || area > hiddenFallback.Area)) {
          hiddenFallback = new WinCandidate { Hwnd = hWnd, Pid = pid, Title = title, Iconic = false, Area = area };
        }
        return true;
      }
      if (!iconic && area < 20000) return true;

      long score = area
        + (isChromeTop ? 4000000L : 0L)
        + (string.IsNullOrEmpty(title) ? 0L : 1000000L)
        + (iconic ? 500000L : 2000000L);
      long bestScore = best == null ? -1 : best.Area;
      if (best == null || score > bestScore) {
        best = new WinCandidate { Hwnd = hWnd, Pid = pid, Title = title, Iconic = iconic, Area = score };
      }
      return true;
    }, IntPtr.Zero);
    return best ?? hiddenFallback;
  }

  public static bool ForceFocus(IntPtr hWnd) {
    if (hWnd == IntPtr.Zero) return false;
    AllowSetForegroundWindow(-1);
    if (IsIconic(hWnd)) {
      ShowWindow(hWnd, 9); // SW_RESTORE
    } else {
      ShowWindow(hWnd, 5); // SW_SHOW
    }

    var fg = GetForegroundWindow();
    uint dummy;
    uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out dummy) : 0;
    uint targetThread = GetWindowThreadProcessId(hWnd, out dummy);
    uint curThread = GetCurrentThreadId();

    bool attachFg = false;
    bool attachTarget = false;
    try {
      if (fgThread != 0 && fgThread != curThread) attachFg = AttachThreadInput(curThread, fgThread, true);
      if (targetThread != 0 && targetThread != curThread) attachTarget = AttachThreadInput(curThread, targetThread, true);

      // Temporary topmost pulse guarantees DWM lifts the window above all normal windows
      SetWindowPos(hWnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
      SetWindowPos(hWnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
      BringWindowToTop(hWnd);
      SwitchToThisWindow(hWnd, true);
      return SetForegroundWindow(hWnd);
    } finally {
      if (attachTarget) AttachThreadInput(curThread, targetThread, false);
      if (attachFg) AttachThreadInput(curThread, fgThread, false);
    }
  }
}
'@

$procs = Get-Process -ErrorAction SilentlyContinue | Where-Object {
  $_.Id -ne $ownPid -and
  $_.ProcessName -match '^Antigravity$'
}
if (-not $procs) {
  $procs = Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $_.Id -ne $ownPid -and
    $_.ProcessName -match '^Antigravity' -and
    $_.ProcessName -notmatch 'neko|electron'
  }
}

$pidSet = New-Object 'System.Collections.Generic.HashSet[uint32]'
foreach ($p in $procs) { [void]$pidSet.Add([uint32]$p.Id) }

if ($pidSet.Count -eq 0) {
  Write-Output '{"ok":false,"status":"NOT_FOUND"}'
  exit 0
}

$best = [NekoFocusWin2]::FindBestWindow($pidSet)
if ($null -eq $best) {
  if (-not $dryRun) {
    $exePath = $procs | ForEach-Object { try { $_.Path } catch { $null } } | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    if ($exePath) {
      Start-Process -FilePath $exePath -ErrorAction SilentlyContinue
      Write-Output '{"ok":true,"status":"RELAUNCH_SIGNAL"}'
      exit 0
    }
  }
  Write-Output '{"ok":false,"status":"NO_VISIBLE_WINDOW"}'
  exit 0
}

if ($dryRun) {
  [ordered]@{
    ok = $true
    status = 'DRY_RUN'
    pid = $best.Pid
    iconic = $best.Iconic
    area = $best.Area
    title = $best.Title
  } | ConvertTo-Json -Compress | Write-Output
  exit 0
}

$focused = [NekoFocusWin2]::ForceFocus($best.Hwnd)
[ordered]@{
  ok = $true
  focused = $focused
  pid = $best.Pid
  title = $best.Title
} | ConvertTo-Json -Compress | Write-Output
`;
}

function focusAntigravityWindow(options = {}) {
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, reason: 'unsupported-platform' });
  }
  const ownPid = options.ownPid || process.pid;
  const dryRun = Boolean(options.dryRun);
  const script = buildFocusScript({ ownPid, dryRun });
  return new Promise((resolve) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { encoding: 'utf8', timeout: 4500, windowsHide: true },
      (err, stdout) => {
        if (err) {
          resolve({ ok: false, error: err.message });
          return;
        }
        const raw = String(stdout || '').trim();
        try {
          resolve(JSON.parse(raw));
        } catch {
          resolve({ ok: false, raw });
        }
      }
    );
  });
}

module.exports = {
  focusAntigravityWindow
};
