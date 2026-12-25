"""Local accounting and private GCE readback. No API calls in this module."""
import datetime as dt
import json
import os
import pathlib
import re
import sys
import time
from decimal import Decimal

CENTRAL_HOUR = Decimal('0.194236') + Decimal('0.005')
BOOT_GIB, DATA_GIB = 20, 100
DISK_HOUR = (BOOT_GIB + DATA_GIB) * Decimal('0.10') / 730
TRANSFER = Decimal('0.23')
CAP = Decimal('2')
# Count a whole session even if install or SSH fails. Include up to two
# additional disk hours PER session and 85 MiB of total egress per session.
RESERVE = Decimal('0.60')
MAX_BYTES = 85 * 1024 * 1024


def require(condition, message):
    if not condition:
        raise ValueError(message)


def estimated(hours, disk_hours, out_bytes):
    return (CENTRAL_HOUR * Decimal(hours) + DISK_HOUR * Decimal(disk_hours)
            + TRANSFER * Decimal(out_bytes) / (2**30))


def eligible(previous, net_credit, extras):
    # The operator reconciles other spend, actual traffic, repricing and
    # unbilled overruns independently before EACH reservation.
    require(0 <= previous < 3, 'session limit')
    require(estimated(2, 4, MAX_BYTES) <= RESERVE, 'price model')
    require(net_credit.is_finite() and extras.is_finite() and extras >= 0, 'bad budget')
    require((previous + 1) * RESERVE + extras <= CAP, 'experiment ceiling')
    require(net_credit >= CAP, 'insufficient verified net credit')


def deadline(now):
    return dt.datetime.fromtimestamp(int(now)+7200, dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def verify(vm, name, cutoff):
    schedule = vm['scheduling']
    require(vm['name'] == name and vm['labels']['forkproof'] == name, 'ownership')
    require(vm['zone'].endswith('/us-central1-a') and vm['machineType'].endswith('/n2-standard-4'), 'shape')
    require(vm['advancedMachineFeatures']['enableNestedVirtualization'] is True, 'nested')
    require(schedule['instanceTerminationAction'] == 'DELETE' and schedule['automaticRestart'] is False
            and schedule['provisioningModel'] == 'STANDARD' and schedule['onHostMaintenance'] == 'TERMINATE',
            'lifetime')
    instant = lambda s: dt.datetime.fromisoformat(s.replace('Z', '+00:00'))
    require(instant(schedule['terminationTime']) == instant(cutoff), 'deadline changed')
    require(not vm.get('serviceAccounts'), 'unexpected account')
    disks = vm['disks']
    require(len(disks) == 2 and all(d['autoDelete'] is True for d in disks), 'disk leak')
    require({(d['source'].split('/')[-1], int(d['diskSizeGb']), d['boot']) for d in disks}
            == {(name, BOOT_GIB, True), (name+'-data', DATA_GIB, False)}, 'disk mismatch')
    interfaces = vm['networkInterfaces']
    require(len(interfaces) == 1 and len(interfaces[0]['accessConfigs']) == 1, 'network count')
    return interfaces[0]['accessConfigs'][0]['natIP']


def inventory(data, name, ip):
    vms, disks, addresses, operations = data
    require(all(isinstance(rows, list) for rows in data), 'unknown inventory')
    names = {name, name+'-data'}
    vm_count = sum(v['name'] == name or v.get('labels', {}).get('forkproof') == name for v in vms)
    disk_count = sum(d['name'] in names for d in disks)
    address_count = sum(a['name'] in names or (bool(ip) and a.get('address') == ip) for a in addresses)
    if ip:
        address_count += sum(c.get('natIP') == ip for v in vms for n in v['networkInterfaces']
                             for c in n.get('accessConfigs', []))
    pending = sum(o['status'] != 'DONE' and o.get('targetLink', '').split('/')[-1] in names for o in operations)
    return [vm_count, disk_count, address_count, pending]


def main():
    action, *args = sys.argv[1:]
    if action == 'deadline':
        print(deadline(time.time()))
    elif action == 'reserve':
        base = pathlib.Path(args[0])
        slots = list(base.glob('fpn2-*'))
        require(all((p/'settled').is_file() for p in slots), 'prior cleanup unconfirmed')
        eligible(len(slots), Decimal(os.environ['FP_NET_CREDIT']), Decimal(os.environ['FP_OVERRUN']))
        name = 'fpn2-' + os.urandom(8).hex()
        (base/name).mkdir(mode=0o700)
        print(name)
    elif action == 'verify':
        print(verify(json.load(sys.stdin), *args))
    elif action == 'inventory':
        folder, name, ip = args
        require(re.fullmatch(r'fpn2-[0-9a-f]{16}', name), 'bad name')
        values = [json.loads((pathlib.Path(folder)/kind).read_text())
                  for kind in ('instances', 'disks', 'addresses', 'operations')]
        counts = inventory(values, name, ip)
        print('instances=%d disks=%d external-ip=%d pending=%d' % tuple(counts))
        require(not any(counts), 'resources remain')
    else:
        raise ValueError('unknown action')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        sys.exit('Budget or resource verification failed. Do not relaunch.')
