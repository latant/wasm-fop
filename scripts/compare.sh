#!/usr/bin/env bash
# Compare every examples/**/X-jvm.pdf (JVM reference) with X-$W.pdf (wasm build; W=js for Node, W=chromium|firefox|webkit for browsers).
#  1. bytes:  identical after normalizing creation timestamps and the document /ID
#  2. pixels: rendered with Ghostscript at $DPI, ImageMagick AE (count of differing pixels) per page
# Exit code 1 if any document is missing, differs in page count, or differs in pixels.
# Byte differences alone are reported but do not fail (set STRICT_BYTES=1 to fail on them too).
set -uo pipefail
DPI="${DPI:-150}"
W="${W:-js}"
OUT="${OUT:-target/compare}"
rm -rf "$OUT"; mkdir -p "$OUT"

normalize() {
  LC_ALL=C sed -E \
    -e 's/\((D:[0-9]{14}[^)]*)\)/(D:0)/g' \
    -e 's#<(dc:date|xmp:CreateDate|xmp:ModifyDate|xmp:MetadataDate)>[^<]*<#<\1><#g' \
    -e 's#/ID \[<[0-9A-F]+> <[0-9A-F]+>\]#/ID []#g' "$1"
}

fail=0; total=0; pixel_ok=0; byte_ok=0
printf "%-45s %5s %5s %-6s %s\n" FILE PG_J PG_W BYTES PIXELS
while read -r jvm; do
  total=$((total+1))
  base="${jvm%-jvm.pdf}"; js="$base-$W.pdf"; name="${base#examples/}"; d="$OUT/$name"; mkdir -p "$d"
  if [[ ! -f "$js" ]]; then printf "%-45s %5s %5s %-6s %s\n" "$name" - - - "MISSING wasm output"; fail=1; continue; fi

  if cmp -s <(normalize "$jvm") <(normalize "$js"); then bytes=same; byte_ok=$((byte_ok+1)); else bytes=DIFF; [[ "${STRICT_BYTES:-0}" == 1 ]] && fail=1; fi

  gs -q -dNOPAUSE -dBATCH -sDEVICE=png16m -r"$DPI" -sOutputFile="$d/jvm-%03d.png" "$jvm" 2>"$d/gs-jvm.err"
  gs -q -dNOPAUSE -dBATCH -sDEVICE=png16m -r"$DPI" -sOutputFile="$d/js-%03d.png" "$js" 2>"$d/gs-js.err"
  pj=$(ls "$d"/jvm-*.png 2>/dev/null | wc -l | tr -d ' '); pw=$(ls "$d"/js-*.png 2>/dev/null | wc -l | tr -d ' ')
  diffpages=0; pixels=0
  for p in "$d"/jvm-*.png; do
    q="${p/jvm-/js-}"; [[ -f "$q" ]] || { diffpages=$((diffpages+1)); continue; }
    # AE = number of differing pixels, printed on stderr. ImageMagick 6 may append warnings and use 1.2e+06 notation.
    ae=$(compare -quiet -metric AE "$p" "$q" "${p/jvm-/diff-}" 2>&1 >/dev/null | grep -oE '^[0-9]+(\.[0-9]+)?(e[+-]?[0-9]+)?' | head -1)
    if [[ -n "$ae" ]]; then ae=$(awk -v v="$ae" 'BEGIN { printf "%d", v }'); else ae=999999; fi
    if [[ "$ae" -gt 0 ]]; then diffpages=$((diffpages+1)); else rm -f "${p/jvm-/diff-}"; fi
    pixels=$((pixels+ae))
  done
  if [[ "$pj" == "$pw" && "$diffpages" == 0 ]]; then r="IDENTICAL"; pixel_ok=$((pixel_ok+1)); else r="DIFF pages=$diffpages pixels=$pixels"; fail=1; fi
  printf "%-45s %5s %5s %-6s %s\n" "$name" "$pj" "$pw" "$bytes" "$r"
done < <(find examples -name '*-jvm.pdf' | sort)

echo "[$W] pixel-identical: $pixel_ok/$total   byte-identical (normalized): $byte_ok/$total   (${DPI} dpi, diffs in $OUT)"
[[ "$total" -gt 0 ]] || { echo "no *-jvm.pdf found; run the JVM harness first"; exit 1; }
exit $fail
