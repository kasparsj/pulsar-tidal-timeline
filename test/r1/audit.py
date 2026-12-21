"""Offline byte and completion checks for current archive smoke profiles."""
import hashlib
import re
import sys
import tarfile
from pathlib import Path

archives, runs = map(Path, sys.argv[1:])
timeline, clock = 'tidal-timeline', 'pulsar-tidal-clock'
checks = (archives / 'SHA256SUMS').read_text().splitlines()


def require(ok, label):
    if not ok:
        raise ValueError(label)


require(len(checks) == 2, 'archive count')
for name in (timeline, clock):
    version = '0.2.0-rc.3' if name == timeline else '0.2.0-rc.2'
    file = archives / f'{name}-{version}.tgz'
    digest = hashlib.sha256(file.read_bytes()).hexdigest()
    require(f'{digest}  {file.name}' in checks, name)
    with tarfile.open(file) as tar:
        entries = tar.getmembers()
        require(all(m.isfile() and m.name.startswith('package/') for m in entries), name)
        sums = [hashlib.sha256(tar.extractfile(m).read()).hexdigest() + '  ' + m.name for m in entries]
        require(sums == (archives / (name + '.inventory')).read_text().splitlines(), 'inventory')
        if name == timeline:
            require('package/haskell/Timeline.ghci' in tar.getnames(), 'attachment script')
            require(not any(m.name in ('package/lib/boot.js', 'package/lib/setup.js') for m in entries), 'retired setup')
    for mode in (('alone', 'first', 'last') if name == timeline else ('first', 'last')):
        record = (runs / f'{mode}-{name}.archive').read_text().strip()
        require(record == f'{digest}  {file.name}', 'input archive ' + mode)
        lines = (runs / f'{mode}-{name}.files').read_text().splitlines()
        require(sorted(lines) == sorted(s.replace('  package/', '  ./') for s in sums), 'extracted ' + mode)
    print(name, len(entries), 'archive files verified')
for mode, order in [('alone', [timeline]), ('first', [timeline, clock]), ('last', [clock, timeline])]:
    log = (runs / f'{mode}.log').read_text()
    require(re.search(r'1 test, 1 assertion, 0 failures, 0 skipped', log), mode)
    expected = [(name, '0.2.0-rc.3' if name == timeline else '0.2.0-rc.2') for name in order]
    require(re.findall(r'^ACTIVE (\S+) (\S+) \d+$', log, re.M) == expected, 'activation order')
    require('three rows' in log and 'untouched Tidal paths' in log, mode)
    if mode != 'alone':
        require('same interpreter, publisher, span, Stop, native fallback' in log, 'service')
    print(mode, 'PASS')
print('R1_ARTIFACTS_VERIFIED')
