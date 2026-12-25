#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ ${FP_PHASE:-} == authorized-live ]]
: "${VIRTAX_API:?}" "${VIRTAX_API_KEY:?}"
case ${FP_EXPERIMENT:-smoke} in
  smoke) node src/main.ts real scenarios/smoke.json ;;
  full) node src/main.ts real scenarios/checkout.json ;;
  *) exit 64 ;;
esac
