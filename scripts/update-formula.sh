#!/bin/bash
# Regenerate Formula/mcp.rb for a release.
# Usage: scripts/update-formula.sh <version> <checksums.txt> [owner/repo]
# checksums.txt is the release's `sha256sum` file (one line per mcp-cli-* asset).
set -euo pipefail

VERSION="${1:?usage: update-formula.sh <version> <checksums.txt> [owner/repo]}"
CHECKSUMS="${2:?usage: update-formula.sh <version> <checksums.txt> [owner/repo]}"
REPO="${3:-redaphid/mcp-cli}"
VERSION="${VERSION#v}"

if ! [[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Invalid version: $VERSION" >&2
  exit 1
fi

sha_of() {
  local sum
  sum=$(awk -v name="$1" '$2 == name || $2 == "*" name { print $1 }' "$CHECKSUMS")
  if ! [[ $sum =~ ^[0-9a-f]{64}$ ]]; then
    echo "No sha256 for $1 in $CHECKSUMS" >&2
    exit 1
  fi
  echo "$sum"
}

DARWIN_ARM=$(sha_of mcp-cli-darwin-arm64)
DARWIN_X64=$(sha_of mcp-cli-darwin-x64)
LINUX_ARM=$(sha_of mcp-cli-linux-arm64)
LINUX_X64=$(sha_of mcp-cli-linux-x64)

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${FORMULA_OUT:-$ROOT/Formula/mcp.rb}"
mkdir -p "$(dirname "$OUT")"
cat > "$OUT" <<RUBY
class Mcp < Formula
  desc "Docker-style CLI for MCP servers that reads Claude Code config"
  homepage "https://github.com/$REPO"
  version "$VERSION"
  license "MIT"

  on_macos do
    on_arm do
      url "https://github.com/$REPO/releases/download/v#{version}/mcp-cli-darwin-arm64"
      sha256 "$DARWIN_ARM"
    end
    on_intel do
      url "https://github.com/$REPO/releases/download/v#{version}/mcp-cli-darwin-x64"
      sha256 "$DARWIN_X64"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/$REPO/releases/download/v#{version}/mcp-cli-linux-arm64"
      sha256 "$LINUX_ARM"
    end
    on_intel do
      url "https://github.com/$REPO/releases/download/v#{version}/mcp-cli-linux-x64"
      sha256 "$LINUX_X64"
    end
  end

  # The binary carries its JavaScript payload after the executable; stripping would drop it.
  skip_clean "bin/mcp"

  def install
    binary = Dir["mcp-cli-*"].first
    chmod 0755, binary
    bin.install binary => "mcp"
    bin.install_symlink "mcp" => "mcp-cli"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/mcp version")
  end
end
RUBY
echo "Wrote $OUT for v$VERSION"
