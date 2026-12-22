# TV local watch-history regression evidence (2026-12-22)

Branch: `fix/tv-local-history`, from `origin/main` `0331236`.

- Red-first regression commit: `f64bfe2`.
- New repository tests on original implementation failed as expected: clearing completed progress removed the show from history; renamed-line progress could not be found/migrated. Existing test expectations for `clearProgress` were updated to preserve records.
- Fix: history cap remains **50 shows** (per Ken's correction). Completed episodes clear only resume-position storage; history is retained. If another episode exists, history moves to that next episode at position 0. Final episodes remain marked completed with their finished position in history while resume position is cleared. Progress storage is keyed by `showId + episodeIndex`; reads migrate legacy line-scoped keys.
- A new `观看记录` TV sidebar page lists records newest first with poster/title/episode/time and opens the selected record's details for continue playback.
- Targeted data-layer and playback tests pass; full TV JVM **184/184**, failures/errors/skipped 0. `:app:lintTvDebug`, `:app:assembleTvDebug` pass.
- Node `node --test ios/Tests/*.test.mjs Tests/*.test.mjs`: **441/448**, with exactly the same seven known non-TV failures already on main (legacy HLS path 1, Windows symlink EPERM 5, red delete-key edit-mode assertion 1). Method budget max 7394 / 18590; `git diff --check` passed.
- No account, backend, D1, or release-package changes performed.
