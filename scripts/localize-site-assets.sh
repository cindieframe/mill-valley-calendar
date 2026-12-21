#!/bin/bash
# Move Townstir's own site pictures (homepage photo, category photos) off Supabase
# Storage and into the site itself (public/images), smaller (Dec 21, 2026).
# Supabase's free plan allows 5 GB of picture traffic a month; Vercel serves files in
# public/ from its own network instead. Uses `sips`, built into every Mac.
# Run once from the project folder:  bash scripts/localize-site-assets.sh
set -e
SRC="https://uacthqlmxhslqzddfxwt.supabase.co/storage/v1/object/public/site-assets"
OUT="public/images"
mkdir -p "$OUT"
fetch() {  # name in Supabase, name here, longest side in pixels
  curl -sSf -o "$OUT/$2" "$SRC/$1"
  sips -Z "$3" -s format jpeg -s formatOptions 72 "$OUT/$2" --out "$OUT/$2" >/dev/null
  echo "  $2  $(( $(stat -f%z "$OUT/$2") / 1024 )) KB"
}
echo "Saving smaller copies in $OUT:"
fetch aranxa-esteve-pOXHU0UEDcg-unsplash.jpg hero.jpg 2000
for c in outdoors arts food community classes gov; do fetch "category-$c-portrait.jpg" "category-$c.jpg" 900; done
fetch category-family-portrait-2.jpg category-family.jpg 900
echo "Done. Next: git add public/images, commit, deploy."
