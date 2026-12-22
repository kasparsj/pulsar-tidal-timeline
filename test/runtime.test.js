const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawnSync} = require('node:child_process')
const {args,prepare} = require('./haskell/runtime')

for (const [name, count] of [['matrix',55], ['attachBusy',2], ['shadow',16], ['faults',17], ['delayed',6],
  ['races',6], ['retention',8], ['rebind',6], ['rebind',6], ['musical',10]]) {
  test(name, () => {
    const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'timeline-stock-')))
    try {
      const shadow = name === 'shadow'
      const boot = shadow ? prepare(cwd, 'shadow.ghci')
        .replace(':script Timeline.ghci', [
          'import qualified Prelude as ShadowPrelude',
          'import Prelude',
          'let unwords = ShadowPrelude.const "sd" :: [ShadowPrelude.String] -> ShadowPrelude.String',
          'let (||) _ _ = ShadowPrelude.True',
          'let (==) _ _ = ShadowPrelude.True',
          ':script Timeline.ghci'
        ].join('\n')).replace('timelineStop\n','') : prepare(cwd, 'checks.ghci')
      const rebind = name === 'rebind'
      const input = boot + (rebind ? fs.readFileSync('test/haskell/rebind.ghci','utf8') :
        shadow ? '' : name + '\n:quit\n')
      const result = spawnSync('ghci', args, {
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

for (const timeout of [false,true]) {
  test(timeout ? 'provisional publisher expires' : 'provisional publisher revoked', () => {
    const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'timeline-auth-')))
    try {
      const boot = prepare(cwd, 'authorization.ghci')
        .replace('fixtureAccepted <- FixtureDirectory.renameFile "pending" "accepted"\n','')
        .replace('timelineStop\n','')
      const input = boot + [
        'session <- tidalStreamWitnessV1 tidal',
        'authorizationCheck "provisional witness available" (ProofList.isPrefixOf "p-" session)',
        'authorizationRejected "unaccepted helper rejected" (t1 "<bd!2>")',
        'authorizationRejected "unaccepted restart rejected" timelineRestart',
        timeout
          ? 'ProofThread.threadDelay 26000000'
          : 'ProofDirectory.removeFile "pending"',
        'authorizationCheckRetired session',
        'pendingExists <- ProofDirectory.doesPathExist "pending"',
        'authorizationCheck "pending removed" (not pendingExists)',
        'ProofPrelude.putStrLn "DONE authorization"',
        ':quit'
      ].join('\n') + '\n'
      const result = spawnSync('ghci', args, {
        cwd,input,encoding:'utf8',timeout:timeout ? 34000 : 12000,killSignal:'SIGKILL',
        env:{...process.env,TMPDIR:cwd,TIDAL_PULSAR_CLOCK_DIR:cwd}
      })
      const log = result.stdout + result.stderr
      assert.ifError(result.error)
      assert.equal(result.status,0,log)
      assert.doesNotMatch(log,/error:|FAIL |\*\*\* Exception/)
      assert.match(log,/^DONE authorization$/m)
      assert.equal((log.match(/^PASS /gm) || []).length,10,log)
      console.log(log)
    } finally {
      fs.rmSync(cwd,{recursive:true,force:true})
    }
  })
}
