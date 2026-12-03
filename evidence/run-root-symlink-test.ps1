$ErrorActionPreference = 'Stop'
$LogPath = 'C:\Users\kenzh\Documents\worktrees\kanju-android-b30\evidence\root-symlink-green.log'
Start-Transcript -Path $LogPath -Force | Out-Null
$env:JAVA_HOME = 'C:\Users\kenzh\.tools\jdk-17.0.21+9'
$env:ANDROID_HOME = 'D:\Tools\apu-android\sdk'
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
Set-Location 'C:\Users\kenzh\Documents\worktrees\kanju-android-b30\android'
python 'C:\Users\kenzh\hark_tasks\memcap.py' 2048 'D:\Tools\apu-android\gradle-8.11.1\bin\gradle.bat' testPhoneDebugUnitTest --tests org.dpdns.zhuiju.PhoneDownloadIntegrationTest --no-daemon
$result = $LASTEXITCODE
Stop-Transcript | Out-Null
exit $result
