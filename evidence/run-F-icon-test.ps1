$ErrorActionPreference = 'Continue'
$repo = 'C:\Users\kenzh\Documents\worktrees\kanju-android-b30'
$log = Join-Path $repo 'evidence\F-icon-test.log'
$red = Join-Path $repo 'evidence\F-icon-red.log'
$env:JAVA_HOME = 'C:\Users\kenzh\.tools\jdk-17.0.21+9'
$env:ANDROID_HOME = 'D:\Tools\apu-android\sdk'
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
Set-Location (Join-Path $repo 'android')
& python 'C:\Users\kenzh\hark_tasks\memcap.py' 2048 'D:\Tools\apu-android\gradle-8.11.1\bin\gradle.bat' testPhoneDebugUnitTest --tests org.dpdns.zhuiju.PhoneDownloadIntegrationTest.phoneLauncherIdentityUsesAdaptiveIconAndBuild30Version --no-daemon *> $log
$result = $LASTEXITCODE
Get-Content -LiteralPath $log
Copy-Item -LiteralPath $log -Destination $red -Force
exit $result
