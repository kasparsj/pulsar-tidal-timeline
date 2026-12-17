const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawnSync} = require('node:child_process')

for (const [name, count] of [['matrix',55], ['faults',17], ['delayed',6],
  ['races',6], ['retention',7], ['rebind',6], ['rebind',6], ['musical',10]]) {
  test(name, () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'timeline-stock-'))
    try {
      fs.copyFileSync('haskell/Timeline.hs', path.join(cwd, 'Timeline.hs'))
      fs.copyFileSync('test/haskell/Checks.hs', path.join(cwd, 'Checks.hs'))
      const rebind = name === 'rebind'
      const input = rebind ? fs.readFileSync('test/haskell/rebind.ghci') :
        'import Checks\n' + name + '\n:quit\n'
      const result = spawnSync('ghci', ['-ignore-dot-ghci', '-v0', '-fobject-code',
        '-DTIMELINE_TEST', 'Checks.hs'], {
        cwd, input, encoding:'utf8', timeout:12000, killSignal:'SIGKILL',
        env:{...process.env, TMPDIR:cwd, TIDAL_PULSAR_CLOCK_DIR:cwd}
      })
      const log = result.stdout + result.stderr
      assert.ifError(result.error)
      assert.equal(result.status, 0, log)
      assert.doesNotMatch(log, /FAIL |\*\*\* Exception|Could not find module/)
      assert.equal((log.match(/error:/g) || []).length, rebind ? 1 : 0, log)
      if (rebind) assert.match(log, /Variable not in scope: missingTimelinePattern/)
      assert.equal((log.match(/Failed to Stream.doTick/g) || []).length, name === 'delayed' ? 1 : 0, log)
      if (name === 'delayed') assert.match(log, /Failed to Stream.doTick: late-rollback/)
      if (name === 'faults') assert.match(log, /PASS faulted thunk\nPASS faulted thunk after GC/)
      assert.match(log, new RegExp('^DONE ' + name + '$', 'm'))
      assert.equal((log.match(/^PASS /gm) || []).length, count, log)
      console.log(name, count, 'checks')
      if (name === 'musical') console.log(result.stdout)
    } finally {
      fs.rmSync(cwd, {recursive:true, force:true})
    }
  })
}
