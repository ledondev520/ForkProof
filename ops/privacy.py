"""Offline source/distribution review. Report paths and line numbers only."""
import pathlib
import re
import sys

RULES = {
    'email': r'[\w.+-]+@[\w-]+\.[A-Za-z]{2,}',
    'personal path': r'/(?:Users|home)/[a-z0-9_.-]+/',
    'phone': r'(?<![\w.-])(?:\+?86[- ]?)?1[3-9]\d{9}(?![\w.-])',
    'cloud identifiers': r'\b[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}\b|\b\d{12}\b|\bprojects/[a-z0-9-]{6,30}/',
    'project assignment': r'(?:--project=|FP_PROJECT=|project_id["\x27]?\s*:\s*["\x27])[a-z][a-z0-9-]{5,29}\b',
    'credential': r'-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:ya29\.|AIza|ghp_|github_pat_|sk-proj-|AKIA)[\w-]{12,}|Bearer [A-Za-z0-9_.-]{12,}',
    'literal secret': r'\b(?:token|password|api[_-]?key|secret)\s*[=:]\s*["\x27][\w.-]{6,}',
    'provider id': r'\b(?:[a-z][a-z-]+-\d{6}-[\w-]{1,8}|\d+-[a-z0-9]+\.apps\.googleusercontent\.com)\b',
}


def scan(root):
    # Git's local object database is outside the published file tree.
    metadata = root / '.git'
    checkout = metadata.is_dir() and (metadata / 'HEAD').is_file()
    for file in sorted(root.rglob('*')) if root.is_dir() else [root]:
        if checkout and metadata in file.parents:
            continue
        if file.is_symlink():
            yield file, 0, 'symlink'
            continue
        if not file.is_file():
            continue
        if (file.name.startswith('.env') or file.name in ('cluster.toml','api-key','id_rsa') or
                file.suffix in ('.sqlite','.db','.pem','.key','.p12','.pfx','.pyc')):
            yield file, 0, 'private or generated file'
            continue
        try:
            text = file.read_text()
        except UnicodeDecodeError:
            yield file, 0, 'binary, inspect separately'
            continue
        for num, line in enumerate(text.splitlines(),1):
            # A generated v4 UUID can end with twelve decimal digits. Only recognize
            # the two synthetic fields, leaving bare cloud numbers fully covered.
            if file.name == 'report.json':
                line = re.sub(r'("(?:nonce|pending_reply_id)"\s*:\s*")[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}"', r'\1uuid"', line)
            for label, rule in RULES.items():
                if re.search(rule, line, re.I):
                    yield file, num, label


if __name__ == '__main__':
    hits = [hit for arg in sys.argv[1:] or ['.'] for hit in scan(pathlib.Path(arg))]
    for f, n, category in hits:
        print(f'{f}:{n} {category}')
    print(f'privacy findings: {len(hits)}')
    sys.exit(bool(hits))
