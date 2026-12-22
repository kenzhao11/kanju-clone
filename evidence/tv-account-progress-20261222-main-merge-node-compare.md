# TV account progress merge: main baseline Node comparison (2026-12-22)

## Revision and commands
- Refreshed `origin/main`: `77207a59f12472aa582fed48d1385ec1179e9d57` (the prior `bb0428a` advanced before this merge attempt).
- Feature source: `origin/feat/tv-account-progress` at `d5ac2fe7817b022c6ff7c0f093f6cd70f0499899`.
- Compared the refreshed main baseline and merged tree using the identical command on this Windows machine and in the same temporary worktree:
  `node --test ios/Tests/*.test.mjs Tests/*.test.mjs`
- Baseline was `bb0428a` before refresh: **438/445 passed; 7 failed**.
- Original merge commit `6b91f22` on `bb0428a`: **438/445 passed; 7 failed**.
- Refreshed main `77207a5` plus TV feature merged: **438/445 passed; 7 failed**.
- All three runs have the exact same seven failing test names. Thus these failures were already present before the TV merge and are unrelated to it. No Node/iOS test was edited or fixed in this work.

## Identical failure list in each run
1. `ios/Tests/bootstrap.test.mjs` — `a legacy HLS package path stays playable as Downloads/hls-<id>/index.m3u8`.
2. `ios/Tests/coverPathGuard.test.mjs` — `旧版缺陷：A 封面链接到 B 封面时，删 A 真的会删掉 B` (Windows symlink creation denied, EPERM).
3. `ios/Tests/coverPathGuard.test.mjs` — `新版：同样的链接被拒绝，删除与写入都碰不到 B 封面` (Windows symlink creation denied, EPERM).
4. `ios/Tests/coverPathGuard.test.mjs` — `封面链接指向封面目录之外：新旧两版都拒绝` (Windows symlink creation denied, EPERM).
5. `ios/Tests/coverPathGuard.test.mjs` — `悬空链接：旧版当「还没落盘」放行、写入会跑到目录外，新版拒绝` (Windows symlink creation denied, EPERM).
6. `ios/Tests/coverPathGuard.test.mjs` — `整剧删除流程：存在链接时不误删别剧封面` (Windows symlink creation denied, EPERM).
7. `ios/Tests/downloadQueue.test.mjs` — `red delete key is revealed only in mine edit mode, never resident`.

## Refreshed main merge gates
- TV JVM full suite: **182/182**, failures/errors/skipped = 0.
- `:app:lintTvDebug`: passed.
- `:app:assembleTvDebug`: passed.
- `node scripts/check-tv-method-budget.mjs`: passed; maximum 7301 instructions, limit 18590.
- `git diff --check`: passed.
- Node suite: **438/445**, exactly the same seven baseline failures listed above.

Raw captured full-suite logs from the earlier `bb0428a` baseline and `6b91f22` comparison were saved under `/tmp` during the preceding run; the refreshed-main run was also captured under `/tmp` and compared by exact test names. This file records the verified counts and names.
