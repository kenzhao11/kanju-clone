# TV local watch-history regression evidence (2026-12-22)

Branch: `fix/tv-local-history`, from `origin/main` `0331236`.

- Red-first regression commit: `f64bfe2`.
- New repository tests on original implementation failed as expected: clearing completed progress removed the show from history; renamed-line progress could not be found/migrated. Existing test expectations for `clearProgress` were updated to preserve records.
- Fix: history cap is **50 shows**. Writing the 51st show evicts the oldest record while retaining the most recently completed show. Completed episodes clear only resume-position storage; history is retained. If another episode exists, history moves to that next episode at position 0. Final episodes remain marked completed with their finished position in history while resume position is cleared. Progress storage is keyed by `showId + episodeIndex`; legacy keys are migrated by exact line name, trying the history line first and the explicitly requested line second (deduplicated). No other legacy line key is guessed or migrated.
- A new `观看记录` TV sidebar page lists records newest first with poster/title/episode/time and opens the selected record's details for continue playback.
- The review follow-up regression covers history-line legacy key missing while the explicitly requested line key exists. Full TV JVM **187/187**, failures/errors/skipped 0; `:app:lintTvDebug` and `:app:assembleTvDebug` pass. Method budget max 7374 / 18590; `git diff --check` passed.
- Node command `node --test ios/Tests/*.test.mjs Tests/*.test.mjs`: **441/448**. Exactly seven failures: `ios/Tests/bootstrap.test.mjs` legacy HLS package path (1); `ios/Tests/coverPathGuard.test.mjs` symlink EPERM (5); `ios/Tests/downloadQueue.test.mjs` red delete key edit mode (1). No extra failures.
- Fix follow-up source: review requested history-line then caller-line fallback; regression `progressMigrationFallsBackToRequestedLineWhenHistoryLineKeyIsMissing` in `android/app/src/testTv/java/org/dpdns/zhuiju/TvDataLayerTest.kt`.
- No account, backend, D1, or release-package changes performed.
