# Checks a published desktop release, signed out. Changes this user's install
# and the audit policy: throwaway runners only.
#
# published installs -From, updates it to -To from the default update feed with
#           the "Restart to update" button, and checks the result.
# fresh     installs the Setup of -To on a clean machine.
param(
  [Parameter(Mandatory)][ValidateSet('published', 'fresh')][string] $Case,
  [Parameter(Mandatory)][AllowEmptyString()][string] $From,
  [Parameter(Mandatory)][AllowEmptyString()][string] $To,
  [Parameter(Mandatory)][string] $Out
)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Runs on a hosted runner only.' }

$repo = '115jon/yap'
$root = Join-Path $env:LOCALAPPDATA 'Yap.App'
$exe = Join-Path $root 'current\Yap.exe'
$data = Join-Path $env:LOCALAPPDATA 'Yap.Data'
$uninstall = 'Software\Microsoft\Windows\CurrentVersion\Uninstall'

# Shown on the run's page.
function Add-Summary([string] $line) { Add-Content $env:GITHUB_STEP_SUMMARY "$line`n" }
function Stop-Early([string] $why) {
  Add-Summary "**Stopped before installing anything:** $why"
  Write-Host "::error::$why"
  exit 1
}

# The versions, checked before anything uses them.
$semver = '\A(0|[1-9][0-9]{0,3})(\.(0|[1-9][0-9]{0,3})){2}\z'
if ($From -notmatch $semver -or $To -notmatch $semver) { Stop-Early 'from and to must be versions like 1.2.3.' }
if ([version] $From -ge [version] $To) { Stop-Early "from ($From) must be older than to ($To)." }
# The app's default feed offers the highest published vX.Y.Z from 4.0.0 on.
$releases = gh api "repos/$repo/releases?per_page=100" | ConvertFrom-Json
if ($LASTEXITCODE) { Stop-Early 'Could not list the releases.' }
$stable = @($releases |
    Where-Object { -not $_.draft -and -not $_.prerelease -and $_.tag_name -match '\Av[0-9]+\.[0-9]+\.[0-9]+\z' } |
    ForEach-Object { [version] $_.tag_name.Substring(1) } |
    Where-Object Major -ge 4 | Sort-Object -Descending)
if ("$($stable[0])" -ne $To) { Stop-Early "to is $To, but the latest published desktop release is $($stable[0]). The default update feed offers only the latest." }
if ($stable -notcontains [version] $From) { Stop-Early "$From is not a published desktop release." }

New-Item -ItemType Directory -Force $Out | Out-Null
$failed = [System.Collections.Generic.List[string]]::new()
$notShown = [System.Collections.Generic.List[string]]::new()
# Set in front of every check made after falling back from the default feed.
$label = ''
Add-Summary "### ${Case}: $(if ($Case -eq 'fresh') { $To } else { "$From -> $To" })"

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Win {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int t, bool repaint);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
}
'@
[void][Win]::SetProcessDPIAware()

function Report([string] $line) {
  Write-Host $line
  Add-Content "$Out\checks.txt" $line
}
function Check([string] $name, [bool] $ok, [string] $detail) {
  Report "$(if ($ok) { 'PASS' } else { 'FAIL' })  $label$name  $detail"
  if (-not $ok) { $failed.Add("$label$name") }
}
# Neither passed nor failed: the run could not put it to the test.
function Skip-Check([string] $name, [string] $why) {
  Report "NOT SHOWN  $label$name  $why"
  $notShown.Add("$label$name")
  Add-Summary "- **NOT SHOWN** ``$label$name``: $why"
}
function Wait-Until([scriptblock] $condition, [int] $seconds) {
  $until = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $until) { if (& $condition) { return $true }; Start-Sleep -Milliseconds 500 }
  return [bool](& $condition)
}
function Get-Yap { @(Get-Process Yap -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }) }
function Get-Version { if (Test-Path $exe) { "$((Get-Item $exe).VersionInfo.ProductVersion)" -replace '^(\d+\.\d+\.\d+).*', '$1' } else { 'none' } }
function Get-Entries {
  @('HKCU:', 'HKLM:' | ForEach-Object { "$_\$uninstall"; "$_\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall" } |
      Where-Object { Test-Path $_ } | Get-ChildItem | Get-ItemProperty |
      Where-Object { "$($_.PSObject.Properties['DisplayName'].Value)" -match '^Yap\b' })
}
function Get-Size([IntPtr] $window) {
  $r = [Win+Rect]::new()
  [void][Win]::GetWindowRect($window, [ref] $r)
  "$($r.Right - $r.Left)x$($r.Bottom - $r.Top)"
}
function Get-Setting {
  $file = Get-ChildItem $data -Recurse -Filter window-state.json -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($file) { Get-Content -Raw $file.FullName | ConvertFrom-Json }
}
function Save-Screen([string] $name) {
  try {
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bitmap = [System.Drawing.Bitmap]::new($b.Width, $b.Height)
    $g = [System.Drawing.Graphics]::FromImage($bitmap)
    $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
    $bitmap.Save("$Out\$name.png", [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bitmap.Dispose()
  } catch { Write-Host "No screenshot ${name}: $_" }
}
# Every start of the installed exe since $since, from the process audit log,
# with its parent and arguments. Velopack's hook runs are not app starts.
function Get-Starts([datetime] $since) {
  Get-WinEvent -FilterHashtable @{ LogName = 'Security'; Id = 4688; StartTime = $since } -ErrorAction SilentlyContinue |
    ForEach-Object {
      $fields = @{}
      foreach ($d in ([xml] $_.ToXml()).Event.EventData.Data) { $fields[$d.Name] = "$($d.'#text')" }
      if ($fields.NewProcessName -ne $exe) { return }
      [pscustomobject]@{
        Id     = [int] $fields.NewProcessId
        Parent = $fields.ParentProcessName
        Args   = ($fields.CommandLine -replace '^("[^"]*"|\S+)\s*', '')
      }
    } | Where-Object Args -NotMatch '--veloapp-'
}
# The Setup of a release, checked against the hash the release lists for it.
function Get-Setup([string] $version) {
  $path = "$env:RUNNER_TEMP\Yap.App-win-Setup.exe"
  $release = gh api "repos/$repo/releases/tags/v$version" | ConvertFrom-Json
  if ($LASTEXITCODE -or $release.draft) { throw "No published release v$version" }
  $want = ($release.assets | Where-Object name -eq 'Yap.App-win-Setup.exe').digest -replace '^sha256:', ''
  Invoke-WebRequest "https://github.com/$repo/releases/download/v$version/Yap.App-win-Setup.exe" -OutFile $path
  $got = (Get-FileHash -Algorithm SHA256 $path).Hash
  if (-not $want -or $got -ne $want) { throw "Setup hash $got, the release lists '$want'" }
  $path
}
function Install-Setup([string] $path, [string] $version) {
  $p = Start-Process $path -ArgumentList '--silent' -PassThru
  if (-not $p.WaitForExit(120000)) { throw 'Setup did not finish in 2 minutes' }
  Check 'installed' ((Get-Version) -eq $version -and (Get-Entries).DisplayVersion -eq $version) "exe $(Get-Version), entry $((Get-Entries).DisplayVersion)"
}
# Left running, a child of this step would keep it open until its time limit.
function Stop-Started { Get-Yap | Stop-Process -Force -ErrorAction SilentlyContinue }
function Test-Install([string] $version) {
  $entries = Get-Entries
  Check 'uninstall-entry' ($entries.Count -eq 1 -and $entries[0].DisplayVersion -eq $version) "$($entries.Count) entry, version $($entries.DisplayVersion -join ', ')"
  $installs = @(Get-ChildItem $env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)} -Directory -Filter 'Yap*' | Where-Object { Get-ChildItem $_.FullName -Recurse -Filter 'Yap.exe' -ErrorAction SilentlyContinue })
  Check 'one-install' ($installs.Count -eq 1) ($installs.Name -join ', ')
}
# Collects the logs, stops what was started and ends the script.
function Complete-Run {
  $script:completing = $true
  $log = Get-ChildItem "$env:LOCALAPPDATA\velopack" -Filter '*.log' -ErrorAction SilentlyContinue
  if ($log) { Copy-Item $log.FullName $Out }
  if (Test-Path "$data\logs") { Copy-Item "$data\logs" "$Out\app-logs" -Recurse -Force }
  Stop-Started
  if ($notShown.Count) { Write-Host "::warning::$Case, NOT SHOWN: $($notShown -join ', ')" }
  $verdict = if ($failed.Count) { "FAILED: $($failed -join ', ')" } else { 'PASSED' }
  if ($notShown.Count) { $verdict += ", NOT SHOWN: $($notShown -join ', ')" }
  Add-Summary "**$verdict**"
  Write-Host "$verdict ($Case, $From -> $To)"
  if ($failed.Count) {
    Get-ChildItem $Out -Filter 'velopack*.log' | ForEach-Object { Get-Content $_ -Tail 60 }
    exit 1
  }
  exit 0
}
# Any error once $Out exists ends the run as a failed check.
trap {
  if ($null -eq $failed) { break }
  $problem = "line $($_.InvocationInfo.ScriptLineNumber): $($_.Exception.Message)" -replace '\s+', ' '
  if ($env:GH_TOKEN) { $problem = $problem.Replace($env:GH_TOKEN, '***') }
  $check = "${label}unexpected-error"
  $failed.Add($check)
  try {
    Report "FAIL  $check  $problem"
    Add-Summary "- **FAIL** ``$check``: $problem"
    # Not again when the error came from there.
    if (-not $completing) { Complete-Run }
  } catch { Write-Host "Could not finish the run: $($_.Exception.Message)" }
  # Reached only when Complete-Run did not finish: stop Yap and give the verdict.
  try { Stop-Started } catch { Write-Host "Could not stop Yap: $($_.Exception.Message)" }
  $verdict = "FAILED: $($failed -join ', ')$(if ($notShown.Count) { ", NOT SHOWN: $($notShown -join ', ')" })"
  Add-Summary "**$verdict**"
  Write-Host $verdict
  exit 1
}
# The old version, with its window at a size that is not the default.
function Start-Old([hashtable] $vars, [string] $log) {
  foreach ($k in $vars.Keys) { Set-Item "env:$k" $vars[$k] }
  $p = Start-Process $exe -PassThru -RedirectStandardError $log
  foreach ($k in $vars.Keys) { Remove-Item "env:$k" }
  if (-not (Wait-Until { $p.Refresh(); $p.MainWindowHandle -ne 0 } 30)) { throw 'The old version showed no window' }
  Start-Sleep 3
  # At least the app's minimum, and on a 1024x768 screen.
  [void][Win]::MoveWindow($p.MainWindowHandle, 0, 0, 1000, 700, $true)
  $p
}

# A clean machine: the published Setup, then a start from the Start menu.
if ($Case -eq 'fresh') {
  $setup = Get-Setup $To
  Report "PASS  setup-hash  matches the digest of release v$To"
  $signature = Get-AuthenticodeSignature $setup
  Check 'setup-signature' ($signature.Status -eq 'Valid') "$($signature.Status), signer: $($signature.SignerCertificate.Subject)"
  if ($signature.Status -ne 'Valid') { Complete-Run }
  Install-Setup $setup $To
  Get-Yap | Stop-Process -Force
  $lnk = Get-ChildItem ([Environment]::GetFolderPath('Programs')) -Recurse -Filter 'Yap.lnk' | Select-Object -First 1
  Check 'start-menu-shortcut' ([bool] $lnk) "$($lnk.Name)"
  if (-not $lnk) { Complete-Run }
  Remove-Item env:GH_TOKEN
  $since = Get-Date
  Start-Process $lnk.FullName
  $up = Wait-Until { @(Get-Yap | Where-Object MainWindowHandle -ne 0).Count -gt 0 } 60
  $first = @(Get-Yap)
  Start-Sleep 30
  Save-Screen 'fresh-started'
  $running = @(Get-Yap)
  $mainExe = if ($running) { "$($running[0].MainModule.FileVersionInfo.ProductVersion)" } else { 'none' }
  Check 'running-version' ($mainExe.StartsWith($To)) "running process is version $mainExe"
  Check 'window' ($up -and @($running | Where-Object MainWindowHandle -ne 0).Count -eq 1) 'the app shows its window'
  Test-Install $To
  $signature = Get-AuthenticodeSignature $exe
  Check 'installed-exe-signature' ($signature.Status -eq 'Valid') "$($signature.Status), signer: $($signature.SignerCertificate.Subject)"
  Check 'still-running' ($first.Count -eq 1 -and $running.Count -eq 1 -and $running[0].Id -eq $first[0].Id) "the same process 30 s later ($($running.Count) running)"
  # Every run opens its dump file up front; only a crash writes into it.
  $files = @(Get-ChildItem "$data\crashes" -Recurse -File -Filter *.dmp -ErrorAction SilentlyContinue)
  $dumps = @($files | Where-Object Length -gt 0)
  $sizes = if ($files) { ": $(@($files | ForEach-Object { "$($_.Length) bytes" }) -join ', ')" }
  $events = @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = 1000, 1002; StartTime = $since } -ErrorAction SilentlyContinue | Where-Object Message -match 'Yap\.exe')
  Check 'no-crash' ($dumps.Count -eq 0 -and $events.Count -eq 0) "$($dumps.Count) crash dumps with content ($($files.Count) file$(if ($files.Count -ne 1) { 's' })$sizes), $($events.Count) Windows crash or hang events"
  Complete-Run
}

# 1. The released Setup of the old version.
Install-Setup (Get-Setup $From) $From
Get-Yap | Stop-Process -Force

# Read now, with the job's token: the app is started without it.
gh release download "v$To" --repo $repo --pattern releases.win.json --dir "$env:RUNNER_TEMP\published"
if ($LASTEXITCODE) { throw "No releases.win.json on v$To" }
$listed = (Get-Content -Raw "$env:RUNNER_TEMP\published\releases.win.json" | ConvertFrom-Json).Assets
$oldSignature = Get-AuthenticodeSignature $exe
if ($env:YAP_UPDATE_URL) { throw 'YAP_UPDATE_URL is already set' }
Remove-Item env:GH_TOKEN

# Process starts, with command lines, go to the Security log.
auditpol /set /subcategory:"{0CCE922B-69AE-11D9-BED3-505054503030}" /success:enable | Out-Null
if ($LASTEXITCODE) { throw 'Could not turn on process auditing' }
reg add 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System\Audit' /v ProcessCreationIncludeCmdLine_Enabled /t REG_DWORD /d 1 /f | Out-Null

# 2. The old version saves a setting (its window size), finds the update on its
# default feed and downloads it.
$vars = @{ YAP_UPDATE_DELAY = '3'; YAP_NULL_SPEAKER = '1' }
$downloaded = @{}
# Velopack deletes a delta once it has applied it, so hash what appears while
# the download runs. Writes nothing: it is called inside a Wait-Until.
$hashPackages = {
  foreach ($file in Get-ChildItem "$root\packages" -Filter "Yap.App-$To-*.nupkg" -ErrorAction SilentlyContinue) {
    if (-not $downloaded.ContainsKey($file.Name)) {
      $hash = (Get-FileHash -Algorithm SHA256 $file.FullName -ErrorAction SilentlyContinue).Hash
      if ($hash) { $downloaded[$file.Name] = $hash }
    }
  }
}
$appLog = "$Out\old.log"
$done = "$([regex]::Escape($To)) downloaded"
$settled = "$done|\[updater\] (failed:|up to date)"
$old = Start-Old $vars $appLog
[void](Wait-Until { & $hashPackages; "$(Get-Content -Raw $appLog)" -match $settled } 180)
$ready = "$(Get-Content -Raw $appLog)" -match $done

$feedLine = "$(Get-Content $appLog | Where-Object { $_ -match '\[updater\] feed http' } | Select-Object -First 1)"
$errorLine = "$(Get-Content $appLog | Where-Object { $_ -match '\[updater\] failed:' } | Select-Object -First 1)"
# GitHub allows 60 unauthenticated listings an hour per address, and a
# runner shares its address. Only that reason leads to the fallback.
$limit = if ($errorLine -match 'http status: (403|429)|rate limit') { (Invoke-RestMethod 'https://api.github.com/rate_limit').resources.core }
if (-not $ready -and $limit -and ($errorLine -match '429' -or $limit.remaining -eq 0)) {
  Skip-Check 'default-feed' "GitHub's limit for this address ($($limit.remaining) of $($limit.limit) left): $errorLine"
  Add-Summary "The update checks below used the release's own feed URL, not the default feed."
  Stop-Process -Id $old.Id -Force
  $old.WaitForExit()
  $label = '[fallback feed] '
  $vars.YAP_UPDATE_URL = "https://github.com/$repo/releases/download/v$To"
  $appLog = "$Out\old-fallback.log"
  $old = Start-Old $vars $appLog
  [void](Wait-Until { & $hashPackages; "$(Get-Content -Raw $appLog)" -match $settled } 180)
  $ready = "$(Get-Content -Raw $appLog)" -match $done
} else {
  Check 'default-feed' ($ready -and $feedLine -match "feed https://github\.com/$repo \(" -and $feedLine -notmatch '\(Env\)') "$feedLine $errorLine"
}
Check 'update-downloaded' $ready $(if ($label) { "from the release's own feed URL, NOT the default feed" } else { 'from the default feed' })
if (-not $ready) { Get-Content $appLog | Write-Host; Complete-Run }

& $hashPackages
# The delta is what was downloaded, unless there was none or it failed.
$full = "$(Get-Content -Raw $appLog)" -match '\(0 delta' -or
  [bool](Get-ChildItem "$env:LOCALAPPDATA\velopack" -Filter '*.log' -ErrorAction SilentlyContinue | Select-String -SimpleMatch 'Falling back to full update')
$package = "Yap.App-$To-$(if ($full) { 'full' } else { 'delta' }).nupkg"
$entry = $listed | Where-Object FileName -eq $package
if ($downloaded.ContainsKey($package)) {
  Check 'package-hash' ($downloaded[$package] -eq $entry.SHA256) "$package $(if ($downloaded[$package] -eq $entry.SHA256) { 'matches' } else { 'does not match' }) releases.win.json"
} else {
  Skip-Check 'package-hash' "$package was gone before it could be read (Velopack checks each download against the feed itself)"
}
# Saved without the frame's invisible border, so a few pixels under 1000.
[void](Wait-Until { $w = (Get-Setting).width; $w -and $w -le 1000 } 15)
$saved = Get-Setting
$old.Refresh()
$size = Get-Size $old.MainWindowHandle

# 3. A real mouse click on the title bar button.
$name = "Restart to update to version $To"
# Not $condition: inside Wait-Until that is its own parameter.
$byName = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, $name)
$script:button = $null
$found = Wait-Until {
  $script:button = [System.Windows.Automation.AutomationElement]::FromHandle($old.MainWindowHandle).FindFirst([System.Windows.Automation.TreeScope]::Descendants, $byName)
  $script:button -and -not $script:button.Current.IsOffscreen -and $script:button.Current.BoundingRectangle.Width -gt 0
} 30
Save-Screen 'before-click'
Check 'button-shown' $found "'$name'"
if (-not $found) {
  [System.Windows.Automation.AutomationElement]::FromHandle($old.MainWindowHandle).FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) |
    ForEach-Object { "$($_.Current.ControlType.ProgrammaticName) $($_.Current.Name)" } | Select-Object -First 80 | Write-Host
  Complete-Run
}
$r = $button.Current.BoundingRectangle
$point = [Win+Point]::new()
$point.X = [int] ($r.X + $r.Width / 2)
$point.Y = [int] ($r.Y + $r.Height / 2)
[void][Win]::SetForegroundWindow($old.MainWindowHandle)
[void][Win]::SetCursorPos($point.X - 3, $point.Y)
Start-Sleep -Milliseconds 200
[void][Win]::SetCursorPos($point.X, $point.Y)
Start-Sleep -Milliseconds 500
$under = [uint32] 0
[void][Win]::GetWindowThreadProcessId([Win]::WindowFromPoint($point), [ref] $under)
Check 'button-on-top' ($under -eq $old.Id) "at $($point.X),$($point.Y) the window under the pointer is Yap's"
$clicked = Get-Date
[Win]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 80
[Win]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)

# 4. Nothing here starts the app again.
Check 'click-quit-old' ($old.WaitForExit(30000)) "$From quit"
[void](Wait-Until { (Get-Version) -eq $To -and @(Get-Yap | Where-Object MainWindowHandle -ne 0).Count -gt 0 } 90)
Start-Sleep 30
Save-Screen 'after-update'

# 5. The result.
$running = @(Get-Yap)
$starts = @(Get-Starts $clicked)
$starts | ForEach-Object { Write-Host "start: by $(Split-Path -Leaf $_.Parent), arguments '$($_.Args)'" }
Check 'started-by-itself-once' ($starts.Count -eq 1 -and $running.Count -eq 1 -and $starts[0].Id -eq $running[0].Id) "$($starts.Count) start after the click, $($running.Count) running"
$mainExe = if ($running) { "$($running[0].MainModule.FileVersionInfo.ProductVersion)" } else { 'none' }
Check 'running-version' ($mainExe.StartsWith($To)) "running process is version $mainExe"
$window = @($running | Where-Object MainWindowHandle -ne 0)
Check 'window' ($window.Count -eq 1) 'the new version shows its window'
Test-Install $To
$now = Get-Setting
Check 'setting-kept' ($saved.width -and $saved.width -le 1000 -and "$($now.width)x$($now.height)" -eq "$($saved.width)x$($saved.height)") "saved $($saved.width)x$($saved.height), now $($now.width)x$($now.height)"
$newSize = if ($window.Count) { Get-Size $window[0].MainWindowHandle } else { 'none' }
Check 'window-restored' ($newSize -eq $size) "was $size, now $newSize"
$newSignature = Get-AuthenticodeSignature $exe
Check 'signature' ($newSignature.Status -eq 'Valid') "$($newSignature.Status), signer: $($newSignature.SignerCertificate.Subject)"
Check 'same-signer' ($oldSignature.Status -eq 'Valid' -and $newSignature.SignerCertificate.Subject -eq $oldSignature.SignerCertificate.Subject) "$From signer ($($oldSignature.Status)): $($oldSignature.SignerCertificate.Subject)"
Complete-Run
