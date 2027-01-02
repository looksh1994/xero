#!/bin/sh
# Every check, side by side. Usage: sh tests/run.sh [folder for screenshots and files]
cd "$(dirname "$0")/.." || exit 1; O=${1:-$(mktemp -d)}; mkdir -p "$O/lo"; f=0
(node tests/engine.test.js "$O/big.json" && python3 tests/excel_check.py make/workbook.xlsx "$O/big.json" "$O/lo") >"$O/engine.log" 2>&1 & p="$!"
for x in a b c; do timeout 100 node tests/page.test.js $x "$O" >"$O/$x.log" 2>&1 & p="$p $!"; done
for i in $p; do wait "$i" || f=1; done; cat "$O"/engine.log "$O"/[abc].log | grep -v '^ok'; echo "passed: $(cat "$O"/[abc].log | grep -c '^ok')"; exit $f
