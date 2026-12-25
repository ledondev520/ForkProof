#!/usr/bin/env bash
# Run with sudo over SSH, after ownership and disk readback on the workstation.
set -euo pipefail
dir=/run/forkproof
[[ -d "$dir" && ! -e "$dir/draining" ]]
systemctl is-active --quiet forkproof-idle
progress() {
  awk '{print int($1)}' /proc/uptime > "$dir/progress.tmp"
  mv "$dir/progress.tmp" "$dir/progress"
}
case ${1:-} in
  tick) progress; exit ;;
  prepare)
    [[ $(uname -m) == x86_64 && $(uname -s) == Linux ]]
    dpkg --compare-versions "$(uname -r | cut -d- -f1)" ge 6.17
    dpkg --compare-versions "$(getconf GNU_LIBC_VERSION | cut -d' ' -f2)" ge 2.34
    grep -qw vmx /proc/cpuinfo
    grep -qx CONFIG_MAPPING_DIRTY_HELPERS=y "/boot/config-$(uname -r)"
    [[ -c /dev/kvm ]]
    disk=/dev/disk/by-id/google-forkproof-data
    [[ -b "$disk" && $(blockdev --getsize64 "$disk") == $((100*1024*1024*1024)) ]]
    # Never format an existing filesystem, partitioned disk or mounted device.
    [[ $(lsblk -nr -o TYPE "$disk") == disk ]]
    [[ -z $(lsblk -nr -o MOUNTPOINT "$disk") ]]
    # wipefs uses -o for a byte offset. Only list signatures, never erase them.
    signatures=$(wipefs --no-act --noheadings --output TYPE "$disk")
    [[ -z $signatures ]]
    mount=/mnt/virtax-data
    mkdir "$mount"
    mkfs.ext4 -q -m 1 "$disk"
    mount "$disk" "$mount"
    mountpoint -q "$mount"
    mkdir "$mount/worker-storage"
    df -B1 "$mount" >&2
    (( $(df --output=avail -B1 "$mount" | tail -1) >= 96*1024*1024*1024 ))
    progress
    export DEBIAN_FRONTEND=noninteractive
    apt-get -qq update </dev/null >&2
    apt-get -qq install -y dkms gcc make "linux-headers-$(uname -r)" </dev/null >&2
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' dkms)" ge 3.0.11
    [[ -d /lib/modules/$(uname -r)/build ]]
    progress
    ip -4 route get 192.0.2.1 | awk 'NR==1 {for(i=1;i<=NF;i++){if($i=="dev") d=$(i+1); if($i=="src") a=$(i+1)} print d,a}'
    ;;
  verify)
    mountpoint -q /mnt/virtax-data
    [[ $(stat -c %s /mnt/virtax-data/pool.img) == 68719476736 ]]
    # 0.1.20 protects /etc/virtax with mode 0700. Read only the expected
    # paths here as root. A caller-side wildcard expands before sudo.
    grep -Fx -e 'local = "/mnt/virtax-data/worker-storage"' -e 'file = "/mnt/virtax-data/pool.img"' /etc/virtax/storage.toml ||
      printf '%s\n' 'Storage paths unavailable in readback' >&2
    df -h /mnt/virtax-data
    df -B1 /mnt/virtax-data/worker-storage
    (( $(df --output=avail -B1 /mnt/virtax-data/worker-storage | tail -1) >= 25*1024*1024*1024 ))
    [[ -c /dev/kvm && -d /sys/module/kvm_intel ]]
    [[ -n $(modinfo -F version virtax_host) && -n $(cat /sys/module/virtax_host/parameters/abi) ]]
    systemctl list-units --type=service --state=running --no-legend | grep -i 'virtax.*worker' >/dev/null
    progress
    ;;
  *) exit 64 ;;
esac
