#!/usr/bin/env bash
# Workstation only. No provider command is run by the default plan.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
root=$PWD
mode=${1:-plan}
zone=us-central1-a
base="${HOME}/.local/state/forkproof-n2"
create_args() {
  args=(compute instances create "$name" "--zone=$zone" --machine-type=n2-standard-4
    --min-cpu-platform="Intel Cascade Lake" --enable-nested-virtualization
    "--image-project=${FP_IMAGE_SOURCE:-IMAGE_SOURCE}" --image=ubuntu-2604-resolute-amd64-v20261222
    --provisioning-model=STANDARD --maintenance-policy=TERMINATE --no-restart-on-failure
    "--termination-time=$cutoff" --instance-termination-action=DELETE
    --boot-disk-size=20GB --boot-disk-type=pd-balanced --boot-disk-auto-delete
    "--create-disk=name=$name-data,device-name=forkproof-data,size=100GB,type=pd-balanced,auto-delete=yes"
    --no-service-account --no-scopes "--labels=forkproof=$name"
    "--metadata-from-file=startup-script=$root/ops/idle_guard.sh" --quiet)
}
if [[ $mode == plan || $mode == --dry-run ]]; then
  FP_IMAGE_SOURCE=IMAGE_SOURCE
  name=fpn2-preview
  cutoff=$(python3 ops/budget.py deadline)
  create_args
  printf 'OFFLINE PLAN | one of three reservations | USD 0.60 each | no API calls\n'
  for arg in "${args[@]}"; do printf '%s\n' "${arg/"$root"/.}"; done
  exit
fi
[[ $mode == start || $mode == check || $mode == cleanup ]] || exit 64
: "${FP_PROJECT:?supply the reviewed project privately}"
export CLOUDSDK_CORE_DISABLE_PROMPTS=1
cloud() { gcloud --project="$FP_PROJECT" "$@"; }
private_ref() {
  # Bind private state to the originally selected project without recording its name.
  printf '%s' "$FP_PROJECT" | shasum -a 256 | cut -d' ' -f1
}
audit() {
  local scratch k
  scratch=$(mktemp -d "$slot/audit.XXXXXX") || return 1
  for k in instances disks addresses operations; do
    if [[ $k == operations ]]; then
      cloud compute operations list --filter='status!=DONE' --format=json > "$scratch/$k" || return 1
    else
      cloud compute "$k" list --format=json > "$scratch/$k" || return 1
    fi
  done
  local status=0
  python3 ops/budget.py inventory "$scratch" "$name" "${ip:-}" || status=1
  rm -f "$scratch"/{instances,disks,addresses,operations}
  rmdir "$scratch" || return 1
  return "$status"
}
settle() {
  audit || return 1
  # No proof that a timed-out create was rejected. Require manual reconciliation.
  [[ -s $slot/identity && -s $slot/ip ]] || return 1
  touch "$slot/settled"
}
cleanup() {
  local current count
  current=$(cloud compute instances list --filter="name=$name" --format=json) || return 1
  count=$(printf '%s' "$current" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))') || return 1
  if [[ $count != 0 ]]; then
    if [[ ! -s $slot/identity ]]; then
      # A disconnect may follow acceptance. Adopt only a single matching intent.
      printf '%s' "$current" | python3 -c '
import json,sys
rows=json.load(sys.stdin)
if len(rows)!=1: sys.exit(1)
v=rows[0]
if v["name"]!=sys.argv[1] or v["labels"]["forkproof"]!=sys.argv[1]: sys.exit(1)
print(v["id"])
' "$name" > "$slot/identity" || return 1
    fi
    if [[ ! -s $slot/ip ]]; then
      ip=$(printf '%s' "$current" | python3 -c '
import json,sys
print(json.load(sys.stdin)[0]["networkInterfaces"][0]["accessConfigs"][0]["natIP"])
') || ip=''
      if [[ -n $ip ]]; then printf '%s\n' "$ip" > "$slot/ip"; fi
    fi
    # No wildcard deletion, even on an exception. Verify immutable VM ID and both disk links.
    printf '%s' "$current" | python3 -c '
import json,sys
rows=json.load(sys.stdin)
name,expected=sys.argv[1:]
if len(rows)!=1: sys.exit(1)
v=rows[0]
if not (v["name"]==name and v["labels"]["forkproof"]==name and str(v["id"])==expected
        and v["zone"].endswith("/us-central1-a") and len(v["disks"])==2
        and {d["source"].split("/")[-1] for d in v["disks"]}=={name,name+"-data"}): sys.exit(1)
' "$name" "$(cat "$slot/identity")" || return 1
    cloud compute instances delete "$name" "--zone=$zone" --delete-disks=all --quiet || return 1
  fi
  settle
}
if [[ $mode != start ]]; then
  name=${2:-}
  [[ $name =~ ^fpn2-[0-9a-f]{16}$ ]]
  slot=$base/$name
  [[ -d $slot && $(private_ref) == "$(cat "$slot/context")" ]]
  ip=''
  if [[ -f $slot/ip ]]; then ip=$(cat "$slot/ip"); fi
  if [[ $mode == check ]]; then settle; else cleanup; fi
  exit
fi

# Start is for a later supervised, credit-covered phase only.
[[ ${FP_PHASE:-} == authorized-live && ${FP_REVIEW:-} == credit-pricing-route-and-cleanup-verified ]]
: "${FP_IMAGE_SOURCE:?supply the image publisher project privately}"
: "${FP_NET_CREDIT:?net credit after concurrent reservations and unbilled usage}"
: "${FP_OVERRUN:?reconciled cumulative excess over reservations in USD}"
: "${FP_SSH_USER:?existing authorized SSH identity}"
[[ ${FP_EXPERIMENT:-smoke} == smoke || ${FP_EXPERIMENT:-smoke} == full ]]
[[ $FP_SSH_USER =~ ^[a-zA-Z0-9_-]+$ ]]
for tool in python3 ssh virtax-install vx node gcloud shasum; do command -v "$tool" >/dev/null; done
python3 -c 'import tomllib'
node ops/check-runtime.mjs
# The installer has no --version. Verify its official release checksum
# when staging it. vx version --json is checked by check-runtime.mjs.
virtax-install up --help >/dev/null
mkdir -p "$base"
mkdir "$base/active" || { echo 'Session lock held. Reconcile first.' >&2; exit 1; }
created=0
finish() {
  local rc=$?
  trap - EXIT HUP TERM INT
  if [[ $created == 1 ]]; then
    if ! cleanup; then
      echo "Cleanup uncertain. Reconcile $name before any further start." >&2
      rc=1
    fi
  fi
  rmdir "$base/active"
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' HUP TERM INT
# Check for other live runs in the selected project, even with a fresh local ledger.
prior=$(cloud compute instances list --filter='labels.forkproof:*' --format='value(name)')
left=$(cloud compute disks list --filter='name~^fpn2-' --format='value(name)')
[[ -z $prior && -z $left ]]
name=$(python3 ops/budget.py reserve "$base")
slot=$base/$name
private_ref > "$slot/context"
echo "Reservation $name"
cutoff=$(python3 ops/budget.py deadline)
printf '%s\n' "$cutoff" > "$slot/deadline"
create_args
created=1
cloud "${args[@]}" > "$slot/create" 2>&1
cloud compute instances describe "$name" "--zone=$zone" --format=json > "$slot/vm"
python3 -c '
import sys,json
v=json.load(sys.stdin)
if v["name"]!=sys.argv[1] or v["labels"]["forkproof"]!=sys.argv[1]:sys.exit(1)
print(v["id"])
' "$name" < "$slot/vm" > "$slot/identity"
ip=$(python3 ops/budget.py verify "$name" "$cutoff" < "$slot/vm")
printf '%s\n' "$ip" > "$slot/ip"
for disk in "$name" "$name-data"; do
  type=$(cloud compute disks describe "$disk" "--zone=$zone" --format='value(type)')
  [[ $type == */pd-balanced || $type == pd-balanced ]]
done
export FP_HOST="$FP_SSH_USER@$ip" FP_SLOT="$slot" FP_CUTOFF="$cutoff"
python3 ops/supervise.py "$cutoff" bash ops/install.sh
