#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
BROWSER_MODE="none"

case "${1:-}" in
  '') ;;
  --browser) BROWSER_MODE="http" ;;
  --browser-in-memory) BROWSER_MODE="in-memory" ;;
  -h|--help)
    printf 'Usage: bash scripts/check.sh [--browser|--browser-in-memory]\n'
    printf '  --browser            Run browser tests through a local HTTP origin.\n'
    printf '  --browser-in-memory  Run actual vendored libraries in an in-memory fixture.\n'
    exit 0
    ;;
  *) printf 'Unknown option: %s\n' "$1" >&2; exit 2 ;;
esac
if [[ $# -gt 1 ]]; then
  printf 'Usage: bash scripts/check.sh [--browser|--browser-in-memory]\n' >&2
  exit 2
fi

command -v python3 >/dev/null 2>&1 || {
  printf 'ERROR: Python 3 is required for Marin CSV checks.\n' >&2
  exit 1
}
command -v node >/dev/null 2>&1 || {
  printf 'ERROR: Node is required for Marin CSV preservation-engine tests.\n' >&2
  exit 1
}

bash -n "$ROOT_DIR/scripts/check.sh"
python3 "$ROOT_DIR/scripts/sync-security-meta.py" --check
python3 "$ROOT_DIR/tests/validate_template.py"
python3 "$ROOT_DIR/tests/test_security_meta.py"
python3 "$ROOT_DIR/vendor/marinos/audit-buttons.py" "$ROOT_DIR" --fail
# Lists copy, download, file reading and upload code the app does itself; it must list nothing.
python3 "$ROOT_DIR/vendor/marinos/audit-shared-helpers.py" "$ROOT_DIR" --fail
# An h1 has one of two sizes (Marin UI 1.41.0); this lists app CSS that sets its own size and must list nothing.
python3 "$ROOT_DIR/vendor/marinos/audit-h1.py" "$ROOT_DIR" --fail
# Outside code must be on the approved list (marin-digital-standards/security/dependencies.md). GitHub runs this on every pull request too.
if [[ -f "$ROOT_DIR/../marin-app-shell/scripts/audit-dependencies.py" && -f "$ROOT_DIR/../marin-digital-standards/security/approved-dependencies.json" ]]; then
  python3 "$ROOT_DIR/../marin-app-shell/scripts/audit-dependencies.py" "$ROOT_DIR" --fail
else
  printf 'SKIP: marin-app-shell and marin-digital-standards are not next to this repo; outside code was not checked.\n' >&2
fi
python3 "$ROOT_DIR/vendor/marinos/audit-footer.py" "$ROOT_DIR" --fail
python3 "$ROOT_DIR/vendor/marinos/audit-header.py" "$ROOT_DIR" --fail
python3 "$ROOT_DIR/vendor/marinos/audit-links.py" "$ROOT_DIR" --fail
python3 "$ROOT_DIR/vendor/marinos/audit-actions.py" "$ROOT_DIR" --fail
python3 "$ROOT_DIR/vendor/marinos/audit-descriptions.py" "$ROOT_DIR" --fail
# No chart library: the shell draws every chart (App Shell 3.13.0).
python3 "$ROOT_DIR/vendor/marinos/audit-charts.py" "$ROOT_DIR" --fail
# Every MarinOS address comes from the catalog (App Shell 3.14.0); this lists one written by hand and must list nothing.
python3 "$ROOT_DIR/vendor/marinos/audit-hosts.py" "$ROOT_DIR" --fail
# Card styles come from Marin UI (1.42.0); this lists copies and redrawn card surfaces and must list nothing.
python3 "$ROOT_DIR/vendor/marinos/audit-cards.py" "$ROOT_DIR" --fail
# Heading levels, form field names and the main landmark (App Shell 2.11.0); it must list no problems.
python3 "$ROOT_DIR/vendor/marinos/audit-a11y.py" "$ROOT_DIR" --fail
# Install and offline files (App Shell 3.16.0): sw.js, the manifest and icons must match marin.yml pwa: and the pages.
python3 "$ROOT_DIR/vendor/marinos/audit-pwa.py" "$ROOT_DIR" --fail

while IFS= read -r -d '' script; do
  node --check "$script"
done < <(find "$ROOT_DIR/assets" "$ROOT_DIR/scripts" "$ROOT_DIR/tests" "$ROOT_DIR/vendor/third-party" \
  -type f \( -name '*.js' -o -name '*.mjs' \) -print0)
printf 'JavaScript syntax: PASS\n'

node --test \
  "$ROOT_DIR/tests/test_csv_engine.js" \
  "$ROOT_DIR/tests/test_csv2_engine.js" \
  "$ROOT_DIR/tests/test_document_loader.js" \
  "$ROOT_DIR/tests/test_large_file_policy.js" \
  "$ROOT_DIR/tests/test_papa_integration.js" \
  "$ROOT_DIR/tests/test_recovery_engine.js" \
  "$ROOT_DIR/tests/test_recovery_store.js" \
  "$ROOT_DIR/tests/test_recovery_coordinator.js" \
  "$ROOT_DIR/tests/test_tabulator_adapter.js" \
  "$ROOT_DIR/tests/test_workspace_state.js" \
  "$ROOT_DIR/tests/test_convert_core.js" \
  "$ROOT_DIR/tests/test_convert_worker.js"
python3 "$ROOT_DIR/tests/test_conversion.py"
printf 'CSV preservation engine, local recovery, large-file policy, Papa Parse integration, and Tabulator adapter: PASS\n'

case "$BROWSER_MODE" in
  http)
    python3 "$ROOT_DIR/tests/browser_csv.py"
    python3 "$ROOT_DIR/tests/browser_files.py"
    python3 "$ROOT_DIR/tests/browser_convert.py"
    python3 "$ROOT_DIR/tests/browser_workspace.py"
    python3 "$ROOT_DIR/tests/browser_recovery.py"
    python3 "$ROOT_DIR/tests/browser_smoke.py"
    python3 "$ROOT_DIR/tests/browser_security.py"
    ;;
  in-memory)
    python3 "$ROOT_DIR/tests/browser_csv.py" --in-memory
    python3 "$ROOT_DIR/tests/browser_files.py" --in-memory
    python3 "$ROOT_DIR/tests/browser_convert.py" --in-memory
    python3 "$ROOT_DIR/tests/browser_workspace.py" --in-memory
    python3 "$ROOT_DIR/tests/browser_recovery.py" --in-memory
    python3 "$ROOT_DIR/tests/browser_smoke.py" --in-memory
    python3 "$ROOT_DIR/tests/browser_security.py" --in-memory
    ;;
  none)
    printf 'SKIP: Browser tests not requested; use --browser or --browser-in-memory.\n'
    ;;
esac
if [[ "$BROWSER_MODE" != "none" ]]; then
  # Install, offline and updates, shared by every app (App Shell 3.16.2). axe-core comes from the shell next to this repo.
  # An empty array is "unbound" under set -u in bash 3.2 (the bash macOS ships), so it is expanded only when it has items.
  PWA_ARGS=()
  AXE="$ROOT_DIR/../marin-app-shell/tests/vendor/axe-core/axe.min.js"
  [[ -f "$AXE" ]] && PWA_ARGS+=(--axe "$AXE")
  python3 "$ROOT_DIR/vendor/marinos/browser-pwa.py" "$ROOT_DIR" ${PWA_ARGS[@]+"${PWA_ARGS[@]}"}
fi
printf 'Requested Marin CSV checks completed successfully.\n'
