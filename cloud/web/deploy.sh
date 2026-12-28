#!/usr/bin/env bash
# Guarded zhuiju-web deployment. Run only from a clean main at origin/main.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
node "$ROOT/scripts/deploy-web-guard.mjs"
