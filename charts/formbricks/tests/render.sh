#!/usr/bin/env bash
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
python3 "$script_dir/../scripts/generate-defaults.py" --check
# Parts share the chart fixtures and failure helpers from the first part, in a fixed order.
source "$script_dir/render/01-checks.sh"
source "$script_dir/render/02-checks.sh"
source "$script_dir/render/03-checks.sh"
source "$script_dir/render/04-checks.sh"
