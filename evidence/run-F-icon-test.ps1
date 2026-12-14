$ErrorActionPreference = 'Stop'
$repo = 'C:\Users\kenzh\Documents\worktrees\kanju-android-b30'
$mode = if ($args.Count -gt 0) { $args[0] } else { 'green' }
if ($mode -notin @('green','final')) { throw "Unknown mode: $mode" }
$logName = if ($mode -eq 'green') { 'evidence\F-icon-green.log' } else { 'evidence\F-gates-final.log' }
$log = Join-Path $repo $logName
$env:JAVA_HOME = 'C:\Users\kenzh\.tools\jdk-17.0.21+9'
$env:ANDROID_HOME = 'D:\Tools\apu-android\sdk'
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
Set-Location (Join-Path $repo 'android')
$memcap = 'C:\Users\kenzh\hark_tasks\memcap.py'
$gradle = 'D:\Tools\apu-android\gradle-8.11.1\bin\gradle.bat'
if ($mode -eq 'final') {
    $tasks = 'testPhoneDebugUnitTest lintPhoneDebug compileTvDebugJavaWithJavac --no-daemon'
} else {
    $tasks = 'testPhoneDebugUnitTest --tests org.dpdns.zhuiju.PhoneDownloadIntegrationTest.phoneLauncherIdentityUsesAdaptiveIconAndBuild30Version --no-daemon'
}
$psi = [System.Diagnostics.ProcessStartInfo]::new()
$psi.FileName = 'python.exe'
$psi.Arguments = "$memcap 2048 $gradle $tasks"
$psi.WorkingDirectory = (Get-Location).Path
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$process = [System.Diagnostics.Process]::new()
$process.StartInfo = $psi
[void]$process.Start()
$stdout = $process.StandardOutput.ReadToEndAsync()
$stderr = $process.StandardError.ReadToEndAsync()
$process.WaitForExit()
$text = $stdout.Result + "`n--- STDERR ---`n" + $stderr.Result
[System.IO.File]::WriteAllText($log, $text, [System.Text.UTF8Encoding]::new($false))
Write-Output $text
exit $process.ExitCode
