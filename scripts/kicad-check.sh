#!/usr/bin/env bash
# Compares this app's reading of real KiCad projects with KiCad's own, and has
# KiCad open what this app writes. Runs in CI, where Docker and the internet are.
#
#   scripts/kicad-check.sh <KiCad image tag> <source tag of the demo projects>...
set -euo pipefail
version="$1"; shift
work="$(pwd)/kicad-work"
rm -rf "$work"; mkdir -p "$work/projects" "$work/exports"

for tag in "$@"; do
  git clone --quiet --depth 1 --filter=blob:none --sparse --branch "$tag" https://github.com/KiCad/kicad-source-mirror "$work/source-$tag" 2>/dev/null
  git -C "$work/source-$tag" sparse-checkout set --no-cone '/demos/' >/dev/null
  mv "$work/source-$tag/demos" "$work/projects/$tag"
  rm -rf "$work/source-$tag"
done

export KICAD_WORK="$work" KICAD_VERSION="$version"
npx vitest run --config vitest.kicad.config.ts tests/kicad/prepare.test.ts

cat > "$work/run.sh" <<'INNER'
#!/usr/bin/env bash
cd /work
kicad-cli version | tee version.txt
while IFS=$'\t' read -r kind file; do
  out="$file.check"
  case "$kind" in
    sch) kicad-cli sch export netlist --format kicadsexpr -o "$out.net" "$file" > "$out.log" 2>&1 || echo "failed: $file" ;;
    pcb)
      # From version 8 KiCad can check a board without its window, and compare it with its schematic.
      # Unless it is asked for all, it names only the first fault of each track.
      kicad-cli pcb drc --all-track-errors --schematic-parity --severity-all --format json -o "$out.json" "$file" > "$out.log" 2>&1 || echo "failed: $file"
      ;;
    sym) kicad-cli sym export svg -o "$out" "$file" > "$out.log" 2>&1 || echo "failed: $file" ;;
    fp) kicad-cli fp export svg -o "$out" "$file" > "$out.log" 2>&1 || echo "failed: $file" ;;
  esac
done < list.tsv
INNER
chmod -R a+rwX "$work"; chmod a+x "$work/run.sh"
docker run --rm -v "$work:/work" "kicad/kicad:$version" /work/run.sh
npx vitest run --config vitest.kicad.config.ts tests/kicad/compare.test.ts
