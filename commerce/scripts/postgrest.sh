#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if command -v postgrest >/dev/null; then command -v postgrest; exit; fi
out="$PWD/node_modules/.bin/postgrest-local"
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) build=macos-aarch64; sha=44d414776e6f3f2ee0082557e7bfbc63fbebe258431a6de6a71d4d010033bcad;;
  Darwin-x86_64) build=macos-x86-64; sha=0fbb5c8aa4f39a531be85774ef29eaafa1b21c600f2262e234ffbfdb4b36a1e0;;
  Linux-x86_64) build=linux-static-x86-64; sha=b71a3d14938c9539d04080d14ecfb21bf2ee010feb8f20261abd38eabcaf2fac;;
  Linux-aarch64) build=linux-static-aarch64; sha=1503b44f19e306e1419360db2c3ad2cf114f4b5bab64b269b87ed1e9b7ee3d38;;
  *) echo 'Install PostgREST 16 first.' >&2; exit 1;;
esac
if [[ ! -x "$out/postgrest" ]]; then
  mkdir -p "$out"
  curl -fLsS "https://github.com/PostgREST/postgrest/releases/download/v16.8/postgrest-v16.8-$build.tar.xz" -o "$out/rest.tar.xz"
  echo "$sha  $out/rest.tar.xz" | shasum -a 256 -c - >&2
  tar xf "$out/rest.tar.xz" -C "$out"
fi
echo "$out/postgrest"
