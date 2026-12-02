#!/usr/bin/env bash
# Pixel-compare every examples/**/X-jvm.pdf against X-js.pdf.
# Renders both with Ghostscript at $DPI and counts differing pixels per page (ImageMagick AE).
set -uo pipefail
DPI="${DPI:-72}"
OUT="${OUT:-target/compare}"
rm -rf "$OUT"; mkdir -p "$OUT"
printf "%-45s %6s %6s %s\n" FILE PAGES_J PAGES_W RESULT
find examples -name '*-jvm.pdf' | sort | while read -r jvm; do
  base="${jvm%-jvm.pdf}"; js="$base-js.pdf"; name="${base#examples/}"; d="$OUT/$name"; mkdir -p "$d"
  if [[ ! -f "$js" ]]; then printf "%-45s %6s %6s %s\n" "$name" - - "MISSING wasm output"; continue; fi
  gs -q -dNOPAUSE -dBATCH -sDEVICE=png16m -r"$DPI" -sOutputFile="$d/jvm-%03d.png" "$jvm" 2>"$d/gs-jvm.err"
  gs -q -dNOPAUSE -dBATCH -sDEVICE=png16m -r"$DPI" -sOutputFile="$d/js-%03d.png" "$js" 2>"$d/gs-js.err"
  pj=$(ls "$d"/jvm-*.png 2>/dev/null | wc -l | tr -d ' '); pw=$(ls "$d"/js-*.png 2>/dev/null | wc -l | tr -d ' ')
  diffpages=0; total=0
  for p in "$d"/jvm-*.png; do
    q="${p/jvm-/js-}"; [[ -f "$q" ]] || { diffpages=$((diffpages+1)); continue; }
    ae=$(compare -metric AE "$p" "$q" "${p/jvm-/diff-}" 2>&1 >/dev/null | cut -d' ' -f1)
    ae=${ae%%.*}; [[ "$ae" =~ ^[0-9]+$ ]] || ae=999999
    [[ "$ae" -gt 0 ]] && diffpages=$((diffpages+1)); total=$((total+ae))
  done
  if [[ "$pj" == "$pw" && "$diffpages" == 0 ]]; then r="IDENTICAL"; else r="DIFF pages=$diffpages pixels=$total"; fi
  printf "%-45s %6s %6s %s\n" "$name" "$pj" "$pw" "$r"
done
