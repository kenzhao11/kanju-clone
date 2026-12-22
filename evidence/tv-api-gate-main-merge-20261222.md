# TV API gate merge-to-main gate (2026-12-22)

- Independent worktree: `C:\Users\kenzh\Documents\worktrees\kanju-tv-local-history`
- Merge base: pushed local-history main `f695e9e38b94e2d1b9f97a91ba086decf40e8fea`
- Source fix: `62e62325d886e79c085f7e7bab66915eab50dd67`
- Merge result: `c1ba954` (conflict only in `android/REGRESSIONS.md`; both complete entries retained in chronological order).
- No backend deployment was performed.

## Gates on merged result

- `:app:testTvDebugUnitTest`: **187/187**, failures/errors/skipped 0.
- `:app:lintTvDebug`: passed.
- `:app:assembleTvDebug`: passed.
- TV method budget: **7374 / 18590** maximum (`TvComposeActivityKt$TvApp$1.invoke`).
- `git diff --check`: passed.
- `node --test ios/Tests/*.test.mjs Tests/*.test.mjs`: **443 passed, 7 failed, 450 total**.

The seven Node failures are the known failures only:

1. `ios/Tests/bootstrap.test.mjs`: legacy HLS package path (1).
2. `ios/Tests/coverPathGuard.test.mjs`: symlink permission `EPERM` (5).
3. `ios/Tests/downloadQueue.test.mjs`: red delete key edit mode (1).

No additional Node failures occurred. `zhuiju-web` was not deployed.
