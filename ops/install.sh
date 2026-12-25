#!/usr/bin/env bash
# The installer and controller stay on the workstation. The host gets no API key from SSH.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
root=$PWD
: "${FP_SLOT:?}" "${FP_HOST:?}" "${FP_CUTOFF:?}"
[[ $FP_PHASE == authorized-live && -d $FP_SLOT ]]
sshargs=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=6 -o ServerAliveInterval=10 -o ServerAliveCountMax=2)
host() { ssh "${sshargs[@]}" "$FP_HOST" "$@"; }
# Bounded readiness checks. Never retry formatting or installation.
ready=0
for ((i=0; i<30; i++)); do
  if host 'sudo -n systemctl is-active --quiet forkproof-idle && sudo -n cloud-init status --wait >/dev/null'; then
    ready=1
    break
  fi
  sleep 5
done
[[ $ready == 1 ]]
host 'sudo -n bash -s -- prepare' < ops/host.sh > "$FP_SLOT/route" 2> "$FP_SLOT/prepare.log"
read -r nic addr < "$FP_SLOT/route"
(
  cd "$FP_SLOT"
  virtax-install init --example single-node
  python3 "$root/ops/configure.py" "$FP_HOST" "$nic" "$addr"
  virtax-install up cluster.toml --dry-run
  virtax-install up cluster.toml
) > "$FP_SLOT/install.log" 2>&1
host 'sudo -n bash -s -- verify' < ops/host.sh
ssh "${sshargs[@]}" -o ExitOnForwardFailure=yes -M -S "$FP_SLOT/control" -fNT \
  -L "127.0.0.1:7400:127.0.0.1:7400" "$FP_HOST"
trap 'ssh -S "$FP_SLOT/control" -O exit "$FP_HOST" >/dev/null 2>&1 || true' EXIT
VIRTAX_API_KEY=$(cat "$FP_SLOT/.virtax-state/api-key")
export VIRTAX_API_KEY VIRTAX_API=127.0.0.1
# Only actual experiment progress refreshes the monotonic clock.
bash ops/smoke.sh | python3 ops/record.py capture | while IFS= read -r line; do
  printf '%s\n' "$line"
  case $line in
    'committed | '*|'point ready '*|[ABC]' | '*|'cold | '*|'trial '*|'suffix '*)
      host 'sudo -n bash -s -- tick' < ops/host.sh ;;
  esac
done
