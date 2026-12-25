"""Capture only sanitized, timestamped live terminal output. Render after teardown."""
import json
import pathlib
import re
import sys
import time

SAFE = re.compile(r'^[A-Za-z0-9 ._:/|,=+>\-]{1,170}$')


def record():
    start = time.monotonic()
    out = None
    for raw in sys.stdin:
        line = raw.strip()
        print(raw, end='', flush=True)
        if re.fullmatch(r'run fp-[a-f0-9]{16}', line):
            out = (pathlib.Path('runs')/line[4:]/'terminal.jsonl').open('x')
        if out and SAFE.fullmatch(line) and line.startswith((
            'run ', 'committed |', 'point ready ', 'A |', 'B |', 'C |', 'cold |',
            'trial ', 'suffix ', 'inventory ', 'source |', 'fork |', 'cluster |', 'storage |')):
            print(json.dumps([round(time.monotonic()-start, 2), line]), file=out, flush=True)
    if out:
        out.close()


def chapters(folder):
    r = json.loads((folder/'report.json').read_text())
    if (r['mode'] != 'virtax' or not r['passed'] or r['target'] != '0.1.20' or
            not r['cleanup']['clean'] or not r['timingsMs'] or r['journal']['tag'] != folder.name
            or not r['reduction']['oneMinimal']):
        raise ValueError('requires a successful live run and complete reduction')
    lines = [json.loads(l) for l in (folder/'terminal.jsonl').read_text().splitlines()]
    def grab(*patterns):
        picked = []
        for pat in patterns:
            t, line = next((t, s) for t, s in lines if s.startswith(pat))
            if not SAFE.fullmatch(line):
                raise ValueError('unsafe terminal output')
            picked.append(f'[{t:7.2f}s]  {line}')
        return picked
    if not re.fullmatch(r'fp-[a-f0-9]{16}',folder.name):
        raise ValueError('unsafe directory')
    sections = [
        ('01   THE MISSING RECEIPT', 'Commit is durable. Delivery is still in RAM.',
         grab('run '+folder.name, 'cluster |', 'committed |')),
        ('02   ONE CUT', 'New disks, one network per guest, same pending reply.',
         grab('point ready ', 'storage |', 'fork | A', 'fork | B', 'fork | C')),
        ('03   THREE FUTURES', 'B violates the business rule. C returns the original order.',
         grab('A |','B |','C |','source |')),
        ('04   WHAT DISK MISSES', 'Cold boot loses the queue. Repeated deletion tests isolate the failure.',
         grab('cold |','suffix ') + ['1-minimal under single deletion. No global claim.']),
        ('05   REPLAY AND RELEASE', 'Original timestamps shown. Edited highlights of a live run.',
         grab('trial 1 ', 'trial 2 ', 'inventory empty') +
         [f"Attempts {r['samples']['attempted']}   Duplicate states {r['samples']['duplicate']}",
          f'node src/main.ts real runs/{folder.name}/reduced.json'])
    ]
    import textwrap
    for index, (title, description, body) in enumerate(sections):
        wrapped = [chunk for line in body for chunk in textwrap.wrap(line,88,subsequent_indent='    ')]
        screen = ['FORKPROOF    /    VIRTAX 0.1.20    /    LIVE TERMINAL EXCERPTS', '',
                  title, '', description, '', *wrapped, '', 'Edited timeline   |   [seconds] from live controller start']
        (folder/f'chapter-{index}.txt').write_text('\n'.join(screen)+'\n')


if __name__ == '__main__':
    if sys.argv[1:] == ['capture']:
        record()
    else:
        chapters(pathlib.Path(sys.argv[1]).resolve())
