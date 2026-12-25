#!/usr/bin/env bash
# Runs only as a startup script on the dedicated disposable guest host.
set -euo pipefail
dir=/run/forkproof
if [[ ${1:-} == --watch ]]; then
  nic=$(ip -4 route get 192.0.2.1 | awk 'NR==1 {for(i=1;i<=NF;i++) if($i=="dev") print $(i+1)}')
  counter="/sys/class/net/$nic/statistics/tx_bytes"
  while :; do
    read -r uptime _ < /proc/uptime
    now=${uptime%.*}
    last=0
    if [[ -f "$dir/progress" ]]; then
      read -r last < "$dir/progress" || last=0
      if ! [[ $last =~ ^[0-9]+$ ]] || (( last > now )); then last=0; fi
    fi
    # Stop early at 70 MiB. This is sampled host traffic, not a billing meter.
    if ! read -r sent < "$counter" || (( sent >= 70*1024*1024 || now-last >= 1200 )); then
      touch "$dir/draining"
      sync
      systemctl poweroff
      exit
    fi
    sleep 10
  done
fi
[[ $(id -u) == 0 && -e /dev/disk/by-id/google-forkproof-data ]]
install -d -m 700 "$dir"
install -m 700 "$0" "$dir/guard"
systemd-run --unit=forkproof-idle "$dir/guard" --watch
