const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawnSync, spawn} = require('node:child_process')
const {once} = require('node:events')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

function fixture() {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'timeline-publisher-')))
  for (const file of ['haskell/Timeline.hs', 'haskell/TimelinePublisher.hs',
    'test/haskell/PublisherChecks.hs']) {
    fs.copyFileSync(file, path.join(cwd, path.basename(file)))
  }
  return {
    cwd,
    env:{...process.env, TMPDIR:cwd, TIDAL_PULSAR_CLOCK_DIR:cwd}
  }
}
const args = ['-ignore-dot-ghci', '-v0', '-fobject-code', '-DTIMELINE_TEST',
  '-DTIMELINE_PUBLISHER_TEST', 'PublisherChecks.hs']

test('publisher lifecycle, bounded work and fault isolation', () => {
  const options = fixture()
  try {
    const result = spawnSync('ghci', args, {...options, input:'checks\n:quit\n',
      encoding:'utf8', timeout:22000, killSignal:'SIGKILL'})
    const log = result.stdout + result.stderr
    assert.ifError(result.error)
    assert.equal(result.status, 0, log)
    assert.doesNotMatch(log, /error:|FAIL |\*\*\* Exception|Could not find module/)
    assert.match(log, /^DONE checks$/m)
    assert.equal((log.match(/^METRICS normal /gm) || []).length, 10)
    assert.equal((log.match(/^PASS clean session exit$/gm) || []).length, 10)
    console.log(log)
  } finally {
    fs.rmSync(options.cwd, {recursive:true, force:true})
  }
})

test('publisher death leaves bounded latest files and clears selected feed', async () => {
  const options = fixture()
  const child = spawn('ghci', args, options)
  const exited = once(child, 'exit')
  let log = ''
  child.stdout.on('data', data => { log += data })
  child.stderr.on('data', data => { log += data })
  child.stdin.write('death\n')
  const watchdog = setTimeout(() => child.kill('SIGKILL'), 15000)
  let feed
  try {
    const until = async predicate => {
      const deadline = Date.now()+6000
      while (!predicate()) {
        assert.ok(Date.now()<deadline, log)
        await delay(20)
      }
    }
    const selection = path.join(options.cwd, 'selection')
    const pidFile = path.join(options.cwd, 'pid')
    await until(() => fs.existsSync(pidFile) && fs.existsSync(selection))
    const pid = Number(fs.readFileSync(pidFile,'utf8'))
    assert.equal(child.pid, pid)
    const session = fs.readFileSync(selection,'utf8')
    assert.match(session, new RegExp('^p-'+pid+'-[a-f0-9]{32}$'))
    const dir = path.join(options.cwd, session)
    const transport = path.join(dir,'transport.json')
    const tracks = path.join(dir,'tracks.json')
    await until(() => fs.existsSync(transport) && fs.existsSync(tracks))
    const TimelineFeed = require('../lib/timeline-feed')
    feed = new TimelineFeed({root:options.cwd, pid, session, child}).start()
    await until(() => feed.snapshot.transport && feed.snapshot.tracks.length===1)
    assert.ok(feed.snapshot.transport.bpm>0)
    assert.deepEqual(feed.snapshot.tracks,[{id:1,sections:[['bd!8',8]]}])
    child.kill('SIGKILL')
    assert.deepEqual(await exited,[null,'SIGKILL'])
    assert.equal(feed.snapshot.transport,null)
    assert.deepEqual(feed.snapshot.tracks,[])
    const before = [transport,tracks].map(file=>fs.readFileSync(file,'utf8'))
    await delay(350)
    assert.deepEqual([transport,tracks].map(file=>fs.readFileSync(file,'utf8')),before)
    assert.ok(fs.readdirSync(dir).length<=4)
    assert.throws(()=>process.kill(pid,0),e=>e.code==='ESRCH')
    console.log('DEATH', pid, session, 'selected feed cleared and PID retired')
  } finally {
    clearTimeout(watchdog)
    if(feed) feed.dispose()
    if(child.exitCode===null && child.signalCode===null) child.kill('SIGKILL')
    await exited
    fs.rmSync(options.cwd,{recursive:true,force:true})
  }
})

test('measure both observer processes together on dense structure', async () => {
  const options = fixture()
  const child = spawn('ghci',args,options)
  const exited = once(child,'exit')
  const watchdog = setTimeout(()=>child.kill('SIGKILL'),15000)
  const file = name=>path.join(options.cwd,name)
  let feed, log = ''
  child.stdout.on('data',data=>{ log+=data })
  child.stderr.on('data',data=>{ log+=data })
  const wait = async predicate=>{
    while (!predicate()) {
      assert.ok(child.exitCode===null && !child.signalCode,log)
      await delay(20)
    }
  }
  try {
    child.stdin.end('benchmark\n:quit\n')
    await wait(()=>fs.existsSync(file('selection')))
    const session = fs.readFileSync(file('selection'),'utf8')
    const Feed = require('../lib/timeline-feed')
    feed = new Feed({root:options.cwd,pid:child.pid,session,child}).start()
    await wait(()=>feed.snapshot.tracks.length===12)
    const begin = process.cpuUsage()
    fs.writeFileSync(file('attached'),'')
    assert.deepEqual(await exited,[0,null])
    const cpu = process.cpuUsage(begin)
    const [ps,transport,tracks] = JSON.parse(fs.readFileSync(file('cpu'),'utf8'))
    const ticks = Math.min(transport,tracks)
    assert.ok(ticks>=9 && ticks<=11)
    console.log('COMBINED dense CPU ms/tick',(ps/1e9+(cpu.user+cpu.system)/1000)/ticks,
      'GHCi ps',ps,'Node us',cpu.user+cpu.system,'frames',transport,tracks)
    assert.doesNotMatch(log,/error:|FAIL |\*\*\* Exception/)
    assert.ok(!fs.existsSync(file(session)))
  } finally {
    clearTimeout(watchdog)
    if(feed) feed.dispose()
    if(child.exitCode===null && !child.signalCode) child.kill('SIGKILL')
    await exited
    fs.rmSync(options.cwd,{recursive:true,force:true})
  }
})
