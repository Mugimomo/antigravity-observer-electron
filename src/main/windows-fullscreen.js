'use strict';

const { spawn } = require('node:child_process');
const readline = require('node:readline');

const DESKTOP_SHELL_CLASSES = new Set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd']);

const POWERSHELL_MONITOR = String.raw`
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
Add-Type @'
using System;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
public static class NekoFullscreenProbe {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Auto)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public int dwFlags; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hWnd, int flags);
  [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
  [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  public static string GetState() {
    var handle = GetForegroundWindow();
    if (handle == IntPtr.Zero) return null;
    RECT window;
    var monitorHandle = MonitorFromWindow(handle, 2);
    var monitor = new MONITORINFO { cbSize = Marshal.SizeOf(typeof(MONITORINFO)) };
    if (!GetWindowRect(handle, out window) || !GetMonitorInfo(monitorHandle, ref monitor)) return null;
    var windowClass = new StringBuilder(256);
    GetClassName(handle, windowClass, windowClass.Capacity);
    uint pid = 0;
    GetWindowThreadProcessId(handle, out pid);
    var escapedClassName = EscapeJson(windowClass.ToString());
    var full = window.Left <= monitor.rcMonitor.Left + 2 && window.Top <= monitor.rcMonitor.Top + 2
      && window.Right >= monitor.rcMonitor.Right - 2 && window.Bottom >= monitor.rcMonitor.Bottom - 2;
    return string.Format(CultureInfo.InvariantCulture,
      "{{\"fullscreen\":{0},\"pid\":{1},\"windowClass\":\"{2}\"}}",
      full ? "true" : "false", pid, escapedClassName);
  }
  private static string EscapeJson(string value) {
    var escaped = new StringBuilder(value.Length);
    foreach (var ch in value) {
      switch (ch) {
        case '\\': escaped.Append("\\\\"); break;
        case '"': escaped.Append("\\\""); break;
        default:
          if (ch >= ' ') escaped.Append(ch);
          break;
      }
    }
    return escaped.ToString();
  }
}
'@
$last = ''
while ($true) {
  $json = [NekoFullscreenProbe]::GetState()
  if ($json -and $json -ne $last) {
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
    $last = $json
  }
  Start-Sleep -Milliseconds 1500
}
`;

function parseFullscreenLine(line, ownPid = process.pid) {
  try {
    const obj = JSON.parse(String(line || '').replace(/\0/g, '').trim());
    if (!obj || typeof obj.fullscreen !== 'boolean') return null;
    const windowClass = typeof obj.windowClass === 'string' ? obj.windowClass : '';
    const pid = Number(obj.pid) || 0;
    const isSelf = pid > 0 && pid === ownPid;
    const isShell = DESKTOP_SHELL_CLASSES.has(windowClass);
    return {
      fullscreen: Boolean(obj.fullscreen && !isShell && !isSelf),
      pid,
      windowClass
    };
  } catch {
    return null;
  }
}

class WindowsFullscreenMonitor {
  constructor(onChange) {
    this.onChange = onChange;
    this.child = null;
    this.lastFullscreen = false;
  }

  start() {
    if (process.platform !== 'win32' || this.child) return;
    try {
      const encoded = Buffer.from(POWERSHELL_MONITOR, 'utf16le').toString('base64');
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        {
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true
        }
      );
      this.child = child;
      const rl = readline.createInterface({ input: child.stdout });
      rl.on('line', (line) => {
        const parsed = parseFullscreenLine(line, process.pid);
        if (!parsed) return;
        if (parsed.fullscreen !== this.lastFullscreen) {
          this.lastFullscreen = parsed.fullscreen;
          try { this.onChange(parsed); } catch {}
        }
      });
      child.once('close', () => {
        if (this.child === child) this.child = null;
      });
      child.once('error', () => {
        if (this.child === child) this.child = null;
      });
    } catch {}
  }

  stop() {
    if (this.child) {
      try { this.child.kill(); } catch {}
      this.child = null;
    }
  }
}

module.exports = {
  WindowsFullscreenMonitor,
  parseFullscreenLine
};
