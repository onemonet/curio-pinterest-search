#!/usr/bin/env bash
# Cross-compile the Go upload helper into bin/ for every supported platform.
set -euo pipefail
cd "$(dirname "$0")/../helper"
GO="${GO:-go}"
command -v "$GO" >/dev/null || GO="$HOME/workspace/tools/go/bin/go"
build() { CGO_ENABLED=0 GOOS="$1" GOARCH="$2" "$GO" build -trimpath -ldflags="-s -w" -o "../bin/$3" .; }
build windows amd64 pinterest-helper-windows-amd64.exe
build linux amd64 pinterest-helper-linux-amd64
build darwin arm64 pinterest-helper-macos-arm64
build darwin amd64 pinterest-helper-macos-amd64
ls -la ../bin
