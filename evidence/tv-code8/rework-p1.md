# TV 0.1.7/code8 审核返修 P1：TVBOX_KEY 仅限 TV 变体

- 问题：`buildConfigField "String", "TVBOX_KEY"` 原先放在 `defaultConfig`，Phone 变体也会生成该字段和值。
- 修复：移至 `productFlavors.tv` 内，Phone flavor 不定义该字段；仍从被 `.gitignore` 忽略的 `android/local.properties` / 环境变量读取并安全转义。
- 验证（未输出密钥明文）：
  - `android/app/build/generated/source/buildConfig/phone/debug/.../BuildConfig.java`：`has_TVBOX_KEY=False`、`has_key_value=False`
  - `android/app/build/generated/source/buildConfig/tv/debug/.../BuildConfig.java`：`has_TVBOX_KEY=True`、`has_key_value=True`
  - Phone debug APK dex/res：无密钥值
  - TV debug APK dex：有内置密钥；TV 版本仍 0.1.7/code8，SHA-256 仍 `d84a019f517c98b65b440228f17c44c3048116956c10b6ccb829be1c0032cc`
- 门禁：`:app:assemblePhoneDebug`、`:app:testTvDebugUnitTest`、`:app:lintTvDebug`、`:app:assembleTvDebug` 通过。
