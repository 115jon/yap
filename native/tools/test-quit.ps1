# Quit and session-end checks against a built Yap.exe (Windows).
#
#   pwsh -File tools/test-quit.ps1 -Exe <path to Yap.exe> [-Case <name>,...]
#
# Each case runs its own copy of the app on the profile "quit-test", with its
# data in a temporary folder, no server, no toasts and no sound. A shown
# window is moved off screen without taking the focus. The session-end
# messages go only to that process's windows: nothing is broadcast, and the
# Windows session is never touched. Every run is stopped at 20 s, or at 20
# windows more than it had before.
param(
    [Parameter(Mandatory)][string]$Exe,
    [string[]]$Case = @('pointer-quit', 'session-hidden', 'session-shown', 'session-cancelled')
)
$ErrorActionPreference = 'Stop'

Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class QuitTestWin {
    delegate bool EnumProc(IntPtr window, IntPtr unused);
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr unused);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);

    public static IntPtr[] Windows(int process) {
        var found = new List<IntPtr>();
        EnumWindows((window, unused) => {
            uint owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner == process) found.Add(window);
            return true;
        }, IntPtr.Zero);
        return found.ToArray();
    }

    // Moves a shown main window off every screen, behind all others.
    public static bool Park(int process) {
        bool parked = false;
        foreach (var window in Windows(process)) {
            var name = new StringBuilder(128);
            GetClassName(window, name, name.Capacity);
            Rect r;
            GetWindowRect(window, out r);
            if (!name.ToString().Contains("QWindowIcon") || r.Right - r.Left < 500 || !IsWindowVisible(window)) continue;
            if (r.Left > -20000) SetWindowPos(window, new IntPtr(1), -30000, -30000, 0, 0, 0x0011);
            parked = true;
        }
        return parked;
    }

    public static void Send(int process, uint message, int w) {
        IntPtr result;
        foreach (var window in Windows(process))
            SendMessageTimeout(window, message, new IntPtr(w), IntPtr.Zero, 2, 5000, out result);
    }
}
'@

function Invoke-Case([string]$Name) {
    $hidden = $Name -ne 'session-shown'
    $root = Join-Path ([IO.Path]::GetTempPath()) "yap-quit-test-$Name-$PID"
    $data = Join-Path $root 'local/Yap.Data/profiles/quit-test'
    New-Item -ItemType Directory -Force $data, (Join-Path $root 'roaming') | Out-Null
    @{ startMinimized = $true; sounds = $false; openOnStartup = $false; closeToTray = $true } |
        ConvertTo-Json | Set-Content (Join-Path $data 'desktop-settings.json')

    $info = [Diagnostics.ProcessStartInfo]::new((Resolve-Path $Exe).Path)
    $info.UseShellExecute = $false
    $info.RedirectStandardError = $true
    $info.WorkingDirectory = $root
    $info.ArgumentList.Add('--profile')
    $info.ArgumentList.Add('quit-test')
    if ($hidden) { $info.ArgumentList.Add('--autostart') }
    foreach ($key in @($info.Environment.Keys) -match '^(YAP_|VELOPACK)') { $null = $info.Environment.Remove($key) }
    $none = 'http://127.0.0.1:9'
    $set = @{
        LOCALAPPDATA = Join-Path $root 'local'; APPDATA = Join-Path $root 'roaming'
        YAP_API_URL = $none; YAP_GATEWAY_ORIGIN = $none; YAP_KOVA_AUTH_URL = $none
        YAP_NO_TOASTS = '1'; YAP_NO_CLIPBOARD = '1'; YAP_NULL_SPEAKER = '1'
        YAP_DEBUG_NO_ACTIVATE = '1'; YAP_GAME_ACTIVITY_SEND = 'off'; YAP_VOICE_STANDBY = 'off'
    }
    # The in-process test pointer is what once kept a hidden quit from ending.
    if ($Name -eq 'pointer-quit') { $set.YAP_TEST_POINTER = '1' }
    if ($Name -in 'pointer-quit', 'session-cancelled') { $set.YAP_TEST_TRAY_QUIT_AFTER_SECS = '8' }
    foreach ($key in $set.Keys) { $info.Environment[$key] = $set[$key] }

    $app = [Diagnostics.Process]::Start($info)
    $log = $app.StandardError.ReadToEndAsync()
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $before = 0; $peak = 0; $sent = $false; $shown = $false; $stopped = ''
    try {
        while (-not $app.WaitForExit(20)) {
            $count = [QuitTestWin]::Windows($app.Id).Count
            $peak = [Math]::Max($peak, $count)
            $seconds = $clock.Elapsed.TotalSeconds
            if ($seconds -lt 5) { $before = [Math]::Max($before, $count) }
            if (-not $hidden) { $shown = [QuitTestWin]::Park($app.Id) -or $shown }
            if (-not $sent -and $seconds -ge 5 -and $Name -like 'session-*') {
                $sent = $true
                $ending = if ($Name -eq 'session-cancelled') { 0 } else { 1 }
                [QuitTestWin]::Send($app.Id, 0x0011, 0)       # WM_QUERYENDSESSION
                [QuitTestWin]::Send($app.Id, 0x0016, $ending) # WM_ENDSESSION
            }
            $limit = if ($seconds -lt 5) { 40 } else { $before + 20 }
            if ($seconds -gt 20) { $stopped = 'still running after 20 s'; break }
            if ($count -gt $limit) { $stopped = "$count windows"; break }
        }
    }
    finally {
        if (-not $app.HasExited) { $app.Kill(); $null = $app.WaitForExit(5000) }
    }
    $lines = $log.GetAwaiter().GetResult() -split "`r?`n"
    Remove-Item -Recurse -Force $root -ErrorAction SilentlyContinue

    $count = { param($pattern) @($lines -match $pattern).Count }
    $failed = @()
    if ($stopped) { $failed += "stopped: $stopped" }
    if (-not $hidden -and -not $shown) { $failed += 'the window never showed' }
    if ($peak -gt $before) { $failed += "windows grew from $before to $peak" }
    if ((& $count '^\[quit\] core shutdown$') -ne 1) { $failed += "core shutdown ran $(& $count '^\[quit\] core shutdown$') times" }
    $expected = if ($Name -in 'session-hidden', 'session-shown') { 1 } else { 0 }
    if ((& $count '^\[quit\] session ending') -ne $expected) { $failed += "session ending seen $(& $count '^\[quit\] session ending') times, expected $expected" }
    # The start clears them too, so only a clear after the quit began counts.
    $from = 0
    while ($from -lt $lines.Count -and $lines[$from] -notmatch '^\[quit\] (requested|session ending)') { $from++ }
    if (-not (@($lines | Select-Object -Skip $from) -match '^\[toast\] messages clear')) { $failed += 'message toasts not cleared on the way out' }

    if ($failed) { "FAIL $Name`: $($failed -join '; ')" }
    else {
        $took = @($lines -match '^\[quit\] cleanup took') -join ' '
        "ok   $Name $took"
    }
}

$results = foreach ($name in $Case) { Invoke-Case $name | Tee-Object -Variable line; Write-Host $line }
if ($results -match '^FAIL') { exit 1 }
