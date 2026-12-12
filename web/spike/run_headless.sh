#!/bin/sh
# usage: run_headless.sh <url path> [seconds]  -- loads the page in headless Chrome and Edge, prints its console
SP="${SP:-${TMPDIR:-/tmp}/nativ-web-test}"
for b in chrome edge; do
  if [ $b = chrome ]; then exe="/c/Program Files/Google/Chrome/Application/chrome.exe"; else exe="/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"; fi
  echo "=== $b"
  timeout ${2:-30} "$exe" --headless=new --no-first-run --user-data-dir="$SP/prof_$b" --enable-logging=stderr --v=0 "http://localhost:8080/$1" 2>&1 \
    | grep -E "CONSOLE|Uncaught" | sed -E 's/.*CONSOLE\([0-9]+\)\] "//; s/", source: .*//' | grep -v -E "^$" | head -${3:-40}
done
