#!/usr/bin/env bash
# Run once on the Core runner, or after simulator tests for app-only PRs.
set -euo pipefail
cd "$(dirname "$0")"

missing=()
for tool in swiftformat swiftlint; do
    command -v "$tool" >/dev/null || missing+=("$tool")
done
if (("${#missing[@]}" > 0)); then
    HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew install "${missing[@]}"
fi

./lint.sh
./test-architecture-lint.sh
./test-run-core-tests.sh
./test-run-tests.sh
ruby ./release-origin-test.rb
