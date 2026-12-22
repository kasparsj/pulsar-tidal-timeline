"""Build both local candidates from explicit file lists, then read back every byte."""
import gzip
import hashlib
import io
import json
import re
import sys
import tarfile
from pathlib import Path

out = Path(sys.argv[1]).resolve()
out.mkdir()
checks = []
for name, root in [('tidal-timeline', Path.cwd()),
                   ('pulsar-tidal-clock', Path('../pulsar-tidal-clock').resolve())]:
    pkg = json.loads((root / 'package.json').read_bytes())
    version = '0.2.0-rc.3' if name == 'tidal-timeline' else '0.2.0-rc.2'
    if pkg['name'] != name or pkg['version'] != version:
        raise ValueError(name)
    files = sorted(['package.json', *pkg['files']])
    if len(set(files)) != len(files):
        raise ValueError('duplicate files')
    payload = {}
    for file in files:
        path = root / file
        if path.resolve() != path or not re.fullmatch(
                r'package\.json|README\.md|CHANGELOG\.md|LICENSE|NOTICE\.md|clock\.tidal|lib/[\w-]+\.js|'
                r'arrangement/(?:README\.md|helpers\.json|(?:preload|render|score)\.py)|'
                r'menus/[\w-]+\.json|styles/[\w-]+\.less|haskell/\w+\.ghci|docs/[\w-]+\.(md|png|hs)', file):
            raise ValueError(file)
        data = path.read_bytes()
        if not file.endswith('.png'):
            text = data.decode()
            if re.search(r'/Users/|/private/var/|/tmp/|BEGIN .*PRIVATE KEY|p-\d+-[a-f0-9]{32}', text):
                raise ValueError(file)
            if file.endswith('.md'):
                for ref in re.findall(r'\]\(([^)]+)\)', text):
                    if '://' not in ref and (path.parent / ref.split('#')[0]).resolve().relative_to(root).as_posix() not in files:
                        raise ValueError((file, ref))
        payload['package/' + file] = data
    archive = out / f"{name}-{pkg['version']}.tgz"
    with archive.open('xb') as raw, gzip.GzipFile(filename='', fileobj=raw, mode='wb', mtime=0, compresslevel=9) as gz:
        with tarfile.open(fileobj=gz, mode='w', format=tarfile.USTAR_FORMAT) as tar:
            for entry, data in payload.items():
                info = tarfile.TarInfo(entry)
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
    with tarfile.open(archive) as tar, (out / (name + '.inventory')).open('x') as inventory:
        if tar.getnames() != list(payload):
            raise ValueError('inventory mismatch')
        for member in tar:
            data = tar.extractfile(member).read()
            if not member.isfile() or member.mode != 0o644 or data != payload[member.name]:
                raise ValueError(member.name)
            print(hashlib.sha256(data).hexdigest(), member.name, sep='  ', file=inventory)
    checks.append(hashlib.sha256(archive.read_bytes()).hexdigest() + '  ' + archive.name)
    print(len(files), 'files:', checks[-1])
(out / 'SHA256SUMS').write_text('\n'.join(checks) + '\n')
