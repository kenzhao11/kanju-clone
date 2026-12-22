# TV account API gate regression evidence (2026-12-22)

Branch: `fix/tv-api-gate`, from `origin/main` `0331236`.

- Red-first regression commit: `e0eb342`.
- Gateway Node tests on the original gateway implementation: 2 new tests failed (TV account allowlist and forwarded-key stripping); existing tests passed.
- Fixed gateway + TV client, then `node --test Tests/maccms-web-gate.test.mjs Tests/maccms-api.test.mjs`: **24/24 passed**.
- TV `TvApiClientTest`: targeted JVM test passed. Full `:app:testTvDebugUnitTest`: **182/182**, errors/failures/skipped 0.
- `:app:lintTvDebug`, `:app:assembleTvDebug`: passed.
- `node --test ios/Tests/*.test.mjs Tests/*.test.mjs`: 443/450; same 7 known unrelated failures as main (legacy HLS path 1, symlink permission EPERM 5, red delete-key edit-mode assertion 1).
- Method budget: max 7301 / 18590; `git diff --check`: passed.
- Security review: `TvApiClient` contains no cookie or account-key logging; `forwardApi` deletes `x-apu-tv-key` before service-binding forwarding. `cloud/web/wrangler.toml` has Workers observability/logging disabled for this Worker to prevent URL secrets from being captured. The test key is fixture-only and is not a production key.
- No deployment or D1 changes performed.
