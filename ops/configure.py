"""Rewrite the installer's own 0.1.20 template only inside a private run directory."""
import ipaddress
import pathlib
import re
import sys
import tomllib
from collections import Counter


def configure(src, ssh, nic, addr):
    if not re.fullmatch(r'[a-zA-Z0-9_.@-]+', ssh) or not re.fullmatch(r'[a-zA-Z0-9_.-]+', nic):
        raise ValueError('unsafe ssh or NIC')
    ip = str(ipaddress.IPv4Address(addr))
    keys = {
        ('release','version'): '"0.1.20"',
        ('cluster','ssh'): f'"{ssh}"',
        ('cluster','at'): f'"{ip}"',
        ('cluster.ranges','blocks'): f'["{ip}/32"]',
        ('cluster.worker','outside'): f'"{nic}"',
        ('worker.storage.pools.local','file'): '"/mnt/virtax-data/pool.img"',
        ('worker.storage.pools.local','size'): '"64GiB"',
        ('ingress','addresses'): f'["{ip}"]',
    }
    seen = Counter()
    lines = []
    section = ''
    for line in src.splitlines():
        text = line.strip()
        if text.startswith('['):
            section = text.split(']')[0].lstrip('[')
        key = text.partition('=')[0].strip()
        pair = section, key
        if pair in keys:
            line = key+' = '+keys[pair]
            seen[pair] += 1
        if text == '[worker.storage.pools.local]':
            # The pool and write-back store are distinct. Virtax keeps 20 GiB
            # free on the store's filesystem, more than this boot disk has.
            lines.extend(['[worker.storage]', 'local = "/mnt/virtax-data/worker-storage"', ''])
        lines.append(line)
        if text == '[[control]]':
            lines.append('api_listen = "127.0.0.1:7400"')
    if seen != Counter({pair: (2 if pair[1]=='blocks' else 1) for pair in keys}):
        raise ValueError('unexpected single-node template')
    result = '\n'.join(lines)+'\n'
    parsed = tomllib.loads(result)
    if not all(len(parsed[k]) == 1 for k in ('control','worker','ingress')):
        raise ValueError('unexpected cluster size')
    return result


if __name__ == '__main__':
    path = pathlib.Path('cluster.toml')
    path.write_text(configure(path.read_text(), *sys.argv[1:]))
