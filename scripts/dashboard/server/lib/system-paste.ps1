# Put dictated text on the Windows clipboard, and optionally press Ctrl+V into
# whatever window has focus. Driven by lib/system-paste.js -- see that file for
# why this exists at all (the browser refuses navigator.clipboard.writeText
# while the tab is backgrounded, which is exactly when the owner wants it).
#
# THE TEXT ARRIVES AS A FILE, NEVER AS AN ARGUMENT. A command line breaks on
# quotes, breaks on newlines, and is capped near 8191 characters; a dictated
# paragraph hits all three. The caller writes UTF-8 and deletes the file
# afterwards, including when this script fails.
#
# WE DO NOT SAVE AND RESTORE THE PREVIOUS CLIPBOARD. Handy (the app this is
# modelled on) does, in src-tauri/src/clipboard.rs. The owner asked for the
# opposite on purpose: after a dictation the transcript must STAY on the
# clipboard so it can be pasted again by hand, into a second window, minutes
# later. Do not "fix" this back into a restore.

param(
  # UTF-8 file holding the text. Already sanitised server-side -- no CR/LF can
  # reach here, which is what stops a Ctrl+V into a terminal from EXECUTING.
  [Parameter(Mandatory = $true)][string]$TextFile,
  [Parameter(Mandatory = $true)][ValidateSet('clipboard', 'paste')][string]$Mode,
  # Handy calls this paste_delay_ms. The clipboard write has to be visible to
  # the FOREGROUND app's own paste handler before the keystroke arrives; with no
  # gap the target reads the previous clipboard contents.
  [int]$DelayMs = 120,
  # A .NET regex for window titles that ARE the dashboard. When the foreground
  # window matches, the Ctrl+V is skipped: the dictation already appended the
  # text to the dashboard's composer, so pasting there too wrote it TWICE
  # (owner report 2026-10-09: "the inserted text is doubled"). The clipboard is
  # still written. Supplied by lib/system-paste.js, its one definition.
  [string]$SkipIfForegroundMatches = ''
)

$ErrorActionPreference = 'Stop'

# Explicit UTF-8 decode rather than Get-Content -Encoding UTF8: the latter
# differs between Windows PowerShell 5.1 and PowerShell 7 on BOM handling, and a
# mangled accent is the kind of failure nobody reports.
$text = [System.IO.File]::ReadAllText($TextFile, [System.Text.Encoding]::UTF8)
if ([string]::IsNullOrEmpty($text)) {
  throw "system-paste: the text file was empty; refusing to clear the clipboard"
}

# Compiled BEFORE the clipboard write so that $DelayMs below measures what it
# claims to. Add-Type invokes the C# compiler and costs a few hundred ms on a
# cold run, which would otherwise silently be added to the gap.
if ($Mode -eq 'paste') {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

namespace ExSecAI {
  // SendInput, not [System.Windows.Forms.SendKeys]. SendKeys posts window
  // messages and is widely unreliable against elevated windows, games and
  // anything that reads raw input; SendInput is the low-level path Handy gets
  // through enigo. Same virtual-key pair enigo uses on Windows: VK_CONTROL +
  // VK_V (0x56), which is layout-independent.
  public static class Keyboard {
    const int INPUT_KEYBOARD = 1;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const ushort VK_CONTROL = 0x11;
    const ushort VK_V = 0x56;

    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT {
      public int dx; public int dy; public uint mouseData;
      public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT {
      public ushort wVk; public ushort wScan; public uint dwFlags;
      public uint time; public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }

    // The full union matters even though only the keyboard arm is used:
    // SendInput validates cbSize against sizeof(INPUT), and a struct carrying
    // only KEYBDINPUT is smaller than the real one on x64, so the call would
    // fail with ERROR_INVALID_PARAMETER and press nothing.
    [StructLayout(LayoutKind.Explicit)]
    struct InputUnion {
      [FieldOffset(0)] public MOUSEINPUT mi;
      [FieldOffset(0)] public KEYBDINPUT ki;
      [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct INPUT { public uint type; public InputUnion u; }

    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    static INPUT Key(ushort vk, bool up) {
      INPUT i = new INPUT();
      i.type = INPUT_KEYBOARD;
      i.u.ki.wVk = vk;
      i.u.ki.dwFlags = up ? KEYEVENTF_KEYUP : 0;
      return i;
    }

    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);

    public static string ForegroundTitle() {
      System.Text.StringBuilder sb = new System.Text.StringBuilder(512);
      GetWindowText(GetForegroundWindow(), sb, sb.Capacity);
      return sb.ToString();
    }

    public static void CtrlV() {
      INPUT[] batch = new INPUT[] {
        Key(VK_CONTROL, false),
        Key(VK_V, false),
        Key(VK_V, true),
        Key(VK_CONTROL, true)
      };
      uint sent = SendInput((uint)batch.Length, batch, Marshal.SizeOf(typeof(INPUT)));
      if (sent != (uint)batch.Length) {
        // Blocked by UIPI (a more-elevated foreground window) or by the input
        // desktop being locked. Loud, because a silent no-op here is the worst
        // outcome: the owner speaks and nothing happens, forever.
        throw new InvalidOperationException(
          "SendInput inserted " + sent + " of " + batch.Length +
          " events (Win32 error " + Marshal.GetLastWin32Error() + ")");
      }
    }
  }
}
'@
}

# Set-Clipboard, not clip.exe: clip.exe pipes through the console codepage and
# mangles anything outside it, and a dictated transcript is routinely accented.
Set-Clipboard -Value $text

if ($Mode -eq 'paste') {
  # Read AFTER the clipboard write and the delay, i.e. as close to the keystroke
  # as possible: the window that would receive the Ctrl+V is the one in front NOW.
  Start-Sleep -Milliseconds $DelayMs
  $title = [ExSecAI.Keyboard]::ForegroundTitle()
  if ($SkipIfForegroundMatches -and $title -match $SkipIfForegroundMatches) {
    # Stdout is the result channel (stderr means failure to the caller).
    Write-Output 'SKIPPED_DASHBOARD_FOCUSED'
    exit 0
  }
  [ExSecAI.Keyboard]::CtrlV()
}

exit 0
