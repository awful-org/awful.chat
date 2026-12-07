#!/bin/sh
# Put the pre-rendered landing page in place for /, in the variant this
# instance's configuration calls for: the No account section, its nav entry
# and the section numbers depend on whether /qs and /qc are on, and the page a
# crawler reads must be the one the app then draws. nginx.conf serves
# landing.html for / alone.
#
# Read out of the config.json that 40-awful-config.sh has just written, as
# 42-awful-cards.sh does, so the page and the app cannot disagree about a flag.
set -eu

HTML=${HTML:-/usr/share/nginx/html}
CONFIG=${CONFIG:-$HTML/config.json}

qs=$(jq -r .useQs "$CONFIG")
qc=$(jq -r .useQc "$CONFIG")
case "$qs$qc" in
  truetrue) variant=landing-qs-qc.html ;;
  truefalse) variant=landing-qs.html ;;
  falsetrue) variant=landing-qc.html ;;
  *) variant=landing.html ;;
esac

# A restarted container keeps its files, and the flags may have changed.
rm -f "$HTML/landing.html"
if [ -f "$HTML/prerender/$variant" ]; then
  cp "$HTML/prerender/$variant" "$HTML/landing.html"
  echo "[awful] landing page: pre-rendered ($variant)"
else
  # nginx falls back to the shell for /, which is what every path got before.
  echo "[awful] landing page: no pre-rendered $variant, / serves the shell"
fi
