"""Offline checks for check.sh's four disposable-profile scenarios."""
import hashlib
import re
import sys
import tarfile
from pathlib import Path

archives, runs = map(Path, sys.argv[1:])
timeline, clock = 'tidal-timeline', 'pulsar-tidal-clock'


def require(ok, label):
    if not ok:
        raise ValueError(label)


def completed(label, count=1):
    text = (runs / (label + '.log')).read_text()
    require(re.search(rf'\b1 test, {count} assertions?, 0 failures, 0 skipped\b', text), label)
    return text


def active(text, version='0.2.0-rc.1'):
    matches = re.findall(r'^ACTIVE (\S+) (\S+) (\d+)$', text, re.M)
    require(matches and all(v == version for _, v, _ in matches), 'version')
    return [name for name, _, _ in matches], matches[0][2]


checks = (archives / 'SHA256SUMS').read_text().splitlines()
require(len(checks) == 2, 'archive count')
removed = (runs / 'removal.log').read_text().splitlines()
for name in (timeline, clock):
    file = archives / f'{name}-0.2.0-rc.1.tgz'
    digest = hashlib.sha256(file.read_bytes()).hexdigest()
    require(f'{digest}  {file.name}' in checks, name)
    with tarfile.open(file) as tar:
        entries = tar.getmembers()
        require(all(m.isfile() and m.name.startswith('package/') for m in entries), name)
        sums = [hashlib.sha256(tar.extractfile(m).read()).hexdigest() + '  ' + m.name for m in entries]
        require(sums == (archives / (name + '.inventory')).read_text().splitlines(), 'inventory')
    for mode in ('alone' if name == timeline else 'clock', 'first', 'last'):
        record = (runs / f'{mode}-{name}.archive').read_text().strip()
        require(record == f'{digest}  {file.name}', 'input archive ' + mode)
        lines = (runs / f'{mode}-{name}.files').read_text().splitlines()
        require(sorted(lines) == sorted(s.replace('  package/', '  ./') for s in sums), 'extracted ' + mode)
        require(f'Removed {name} from {mode}' in removed, 'removal ' + mode)
    print(name, len(entries), 'files verified in three homes')

completed('clock-standalone', 102)
old = completed('last-previous')
require(active(old, '0.1.0')[0] == [timeline, clock] and 'restored and removed' in old, 'upgrade')
for mode, order in [('alone', [timeline]), ('first', [timeline, clock]), ('last', [clock, timeline])]:
    prepare = completed(mode + '-prepare')
    test = completed(mode + '-' + mode)
    names, pid = active(test)
    require(active(prepare)[1] != pid and 'selection saved' in prepare, 'restart')
    require(order == names and 'three rows' in test, mode)
    require('restored both paths and removed build' in test, 'restore')
    if mode != 'alone':
        require('same interpreter, publisher, span, Stop, native fallback' in test, 'service')
    print(mode, order, 'PASS')
print('R1_ARTIFACTS_VERIFIED')
