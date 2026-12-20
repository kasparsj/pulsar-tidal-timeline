const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {EventEmitter} = require('node:events')
const Feed = require('../lib/timeline-feed')
const {bind,limits} = require('../lib/timeline-bridge')
const {session,frames} = require('./frames')

async function fixture(t) {
  const child = new EventEmitter()
  let now = 10000, mono = 0
  const files = frames()
  const feed = new Feed({session,child},{now:()=>now, mono:()=>mono,
    read:k=>typeof files[k] === 'function' ? files[k]() : JSON.stringify(files[k])})
  t.after(()=>feed.dispose())
  feed.start().start()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(feed.snapshot.tracks.length,1)
  return {feed,files,child,advance(ms,wall=ms) { now += wall; mono += ms }}
}

test('unchanged reads, suspended reader and clock regression never renew deadlines',async t=>{
  const {feed,advance,files} = await fixture(t)
  advance(999)
  await feed.poll('tracks')
  advance(1,0)
  assert.deepEqual(feed.snapshot.tracks,[])
  assert.equal(feed.snapshot.transport.cycle,13.25)
  advance(2000)
  assert.equal(feed.snapshot.transport,null)
  Object.assign(files,frames(2,12999))
  await feed.poll('transport')
  await feed.poll('tracks')
  assert.deepEqual(feed.snapshot.tracks,[])
  advance(1)
  files.tracks = frames(3,13000).tracks
  await feed.poll('tracks')
  assert.deepEqual(feed.snapshot.tracks,[])
  files.tracks = frames(4,13000).tracks
  await feed.poll('tracks')
  assert.equal(feed.snapshot.tracks.length,1)
  advance(10,-2)
  assert.equal(feed.snapshot.transport,null)
})

test('strict complete snapshots and per-channel fault isolation',async t=>{
  const {feed,files} = await fixture(t)
  let n = 1
  const row = frames().tracks.tracks[0]
  for (const bad of [{version:1},{session:session+'x'},{extra:true},{sequence:0},
    {tracks:[row,row]},{tracks:[{...row,id:17}]},{tracks:[{...row,cycles:[]}]},
    {tracks:[{...row,cycles:Array(33).fill([])}]},{tracks:[{...row,start:1.2}]},
    ...[['',0],['bad"',0],['x',-0.1],['x',1],['x',1.2],['x',1,2]].map(
      part=>({tracks:[{id:2,start:13,cycles:[[part]]}]})),{tracks:[]}]) {
    files.tracks = {...frames(++n).tracks,...bad}
    await feed.poll('tracks')
    assert.deepEqual(feed.snapshot.tracks,[])
    assert.equal(feed.snapshot.transport.bpm,120)
    files.tracks = frames(++n).tracks
    await feed.poll('tracks')
    assert.ok(Object.isFrozen(feed.snapshot.tracks[0].cycles[0][0]))
  }
  for (const data of ['{',' '.repeat(65537),JSON.stringify(files.tracks).replace('{','{"version":1,')]) {
    files.tracks = () => data
    await feed.poll('tracks')
    assert.deepEqual(feed.snapshot.tracks,[])
    assert.ok(feed.snapshot.transport)
  }
  files.transport = {...frames(2).transport,bpm:0}
  await feed.poll('transport')
  assert.equal(feed.snapshot.transport,null)
})

test('future data, duplicate changes and reordered frames stay withdrawn',async t=>{
  const {feed,files,advance} = await fixture(t)
  files.tracks = frames(2,10100).tracks
  await feed.poll('tracks')
  advance(100)
  await feed.poll('tracks')
  assert.deepEqual(feed.snapshot.tracks,[])
  for (const [seq,time,ok] of [[3,10100,true],[2,10100,false],[3,10100,false],
    [4,10100,true],[5,10000,false],[6,10100,true],[6,10100,false],[7,9000,false]]) {
    files.tracks = frames(seq,time).tracks
    if (seq===6 && !ok) files.tracks.tracks[0].id = 2
    await feed.poll('tracks')
    assert.equal(feed.snapshot.tracks.length,Number(ok))
  }
})

test('one outstanding read per channel, delayed completion cannot resurrect a lost session',async t=>{
  for (const action of ['exit','conflict','stop','dispose','timeout']) {
    const {feed,child,files,advance} = await fixture(t)
    let release, calls = 0
    files.tracks = () => new Promise(resolve=>{ calls++; release=resolve })
    const pending = feed.poll('tracks')
    for(let i=0;i<100;i++) await feed.poll('tracks')
    assert.equal(calls,1)
    advance(500)
    files.transport = frames(2,10500).transport
    await feed.poll('transport')
    assert.equal(feed.snapshot.transport.sequence,2)
    if (action==='exit') child.emit('exit')
    else if (action==='timeout') advance(3000)
    else feed[action]()
    release(JSON.stringify(frames(2,10500).tracks))
    await pending
    assert.deepEqual(feed.snapshot.tracks,[])
    assert.equal(feed.snapshot.transport,null)
    if(action==='stop') {
      feed.stop()
      feed.start()
      feed.stop()
    }
    feed.dispose()
    feed.dispose()
    assert.equal(child.listenerCount('exit'),0)
    assert.throws(()=>feed.start(),/Disposed/)
  }
})

test('private selection, bounded files and directory substitution',async t=>{
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'timeline-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const dir = path.join(root,session)
  fs.mkdirSync(dir,{mode:0o700})
  const selection = {root,session,pid:123}
  assert.throws(()=>bind({...selection,pid:124}))
  const read = bind(selection)
  for(const [k,size] of Object.entries(limits)) {
    const file = path.join(dir,k+'.json')
    fs.writeFileSync(file,'x'.repeat(size),{mode:0o600})
    assert.equal((await read(k)).length,size)
    fs.appendFileSync(file,'x')
    await assert.rejects(read(k))
    fs.writeFileSync(file,Buffer.from([255]))
    await assert.rejects(read(k))
    fs.chmodSync(file,0o644)
    await assert.rejects(read(k))
    fs.renameSync(file,file+'.other')
    fs.symlinkSync(file+'.other',file)
    await assert.rejects(read(k))
  }
  fs.renameSync(dir,dir+'-old')
  fs.symlinkSync(dir+'-old',dir)
  assert.throws(()=>bind(selection))
  await assert.rejects(read('tracks'))
  fs.unlinkSync(dir)
  fs.mkdirSync(dir,{mode:0o700})
  await assert.rejects(read('tracks'),/replaced/)
})

test('expired transport fences a pending track read across reconnection',async t=>{
  const {feed,files,advance} = await fixture(t)
  let release
  files.tracks = ()=>new Promise(resolve=>{ release=resolve })
  const pending = feed.poll('tracks')
  advance(100)
  files.transport = null
  await feed.poll('transport')
  assert.equal(feed.snapshot.transport,null)
  advance(20)
  files.transport = frames(2,10120).transport
  await feed.poll('transport')
  release(JSON.stringify(frames(2,10050).tracks))
  await pending
  assert.deepEqual(feed.snapshot.tracks,[])
  advance(1)
  files.tracks = frames(3,10121).tracks
  await feed.poll('tracks')
  assert.deepEqual(feed.snapshot.tracks,[])
  files.tracks = frames(4,10121).tracks
  await feed.poll('tracks')
  assert.deepEqual(feed.snapshot.tracks,[])
  files.tracks = frames(5,10121).tracks
  await feed.poll('tracks')
  assert.equal(feed.snapshot.tracks.length,1)
})

test('subscriber stop during delivery cannot leave a later listener with stale claims',async t=>{
  const {feed,files} = await fixture(t)
  let final
  feed.subscribe(s=>{ if(s.tracksSequence===2) feed.stop() })
  const off = feed.subscribe(s=>{ final=s })
  files.tracks=frames(2).tracks
  await feed.poll('tracks')
  assert.equal(final.transport,null)
  assert.deepEqual(final.tracks,[])
  off()
})

for (const size of ['reference','dense']) test('measure reader CPU at production cadence '+size,async t=>{
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'timeline-rate-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const dir = path.join(root,session)
  fs.mkdirSync(dir,{mode:0o700})
  const feed = new Feed({root,pid:123,session})
  t.after(()=>feed.dispose())
  const start = process.cpuUsage()
  for (let n=1;n<=10;n++) {
    const pair = frames(n,Date.now())
    pair.tracks.tracks.push({id:2,start:13,cycles:[[['cp',0]]]},
      {id:3,start:13,cycles:[[['arpy',0]]]})
    if (size === 'dense') pair.tracks.tracks = Array.from({length:16},(_,i)=>
      ({id:i+1,start:13,cycles:Array(2).fill(Array(16).fill(['bd',0]))}))
    for(const [k,v] of Object.entries(pair)) {
      const file = path.join(dir,k+'.json')
      fs.writeFileSync(file+'.part',JSON.stringify(v),{mode:0o600})
      fs.renameSync(file+'.part',file)
    }
    feed.start()
    await new Promise(resolve=>setTimeout(resolve,250))
  }
  const elapsed = process.cpuUsage(start)
  // A poll may coincide with the final rename. Allow one further read.
  if (feed.snapshot.tracksSequence !== 10) await new Promise(resolve=>setTimeout(resolve,300))
  assert.equal(feed.snapshot.tracksSequence,10)
  assert.equal(feed.snapshot.tracks.length,size==='dense'?16:3)
  console.log('Node reader plus fixture process CPU ms/tick',size,(elapsed.user+elapsed.system)/10000)
})

test('expiry inside a subscriber supersedes positive delivery to later subscribers',async t=>{
  for (const nested of [true,false]) {
    const {feed,files,advance} = await fixture(t)
    const received = []
    feed.subscribe(s=>{
      if (s.tracksSequence===2) {
        advance(1000)
        if (nested) assert.deepEqual(feed.snapshot.tracks,[])
      }
    })
    feed.subscribe(s=>received.push(s.tracksSequence))
    files.tracks=frames(2).tracks
    await feed.poll('tracks')
    assert.deepEqual(received,[1,null])
  }
})

test('interpreter exit retires a suspended feed',async t=>{
  const {feed,child} = await fixture(t)
  feed.stop()
  child.emit('exit')
  assert.throws(()=>feed.start(),/Disposed/)
  assert.equal(child.listenerCount('exit'),0)
})

test('a stalled wall clock cannot renew a delayed read',async t=>{
  const {feed,files,advance} = await fixture(t)
  let release
  files.tracks = ()=>new Promise(resolve=>{ release=resolve })
  const pending = feed.poll('tracks')
  advance(1100,0)
  files.tracks = frames(2).tracks
  release(JSON.stringify(files.tracks))
  await pending
  assert.deepEqual(feed.snapshot.tracks,[])
  await feed.poll('tracks')
  assert.deepEqual(feed.snapshot.tracks,[])
})

test('wall rollback and recovery cannot revive an outstanding pre-loss read',async t=>{
  const {feed,files,advance} = await fixture(t)
  let release
  advance(50)
  files.tracks = ()=>new Promise(resolve=>{ release=resolve })
  const pending = feed.poll('tracks')
  advance(10,-1050)
  assert.equal(feed.snapshot.transport,null)
  advance(10,1100)
  files.transport = frames(2,10100).transport
  await feed.poll('transport')
  files.tracks = frames(2,10050).tracks
  release(JSON.stringify(files.tracks))
  await pending
  assert.deepEqual(feed.snapshot.tracks,[])
  await feed.poll('tracks')
  assert.deepEqual(feed.snapshot.tracks,[])
})

for (const recovered of [10200,10050]) test(`unseen tracks stay withdrawn after rollback with transport sampled at ${recovered}`,async t=>{
  const {feed,files,advance} = await fixture(t)
  advance(100)
  files.tracks = frames(2,10100).tracks
  advance(10,-1100)
  assert.equal(feed.snapshot.transport,null)
  advance(10,1200)
  files.transport = frames(2,recovered).transport
  await feed.poll('transport')
  await feed.poll('tracks')
  assert.deepEqual(feed.snapshot.tracks,[])
  advance(250)
  files.tracks = frames(3,10450).tracks
  await feed.poll('tracks')
  assert.deepEqual(feed.snapshot.tracks,[])
  files.tracks = frames(4,10450).tracks
  await feed.poll('tracks')
  assert.equal(feed.snapshot.tracks.length,1)
})

test('first unread tracks after rollback can be newer than the reconnect clock',async t=>{
  const {feed,files,advance} = await fixture(t)
  advance(250)
  files.tracks = frames(2,10250).tracks
  advance(10,-1250)
  assert.equal(feed.snapshot.transport,null)
  advance(1100)
  files.transport = frames(2,10100).transport
  await feed.poll('transport')
  advance(250)
  await feed.poll('tracks')
  assert.deepEqual(feed.snapshot.tracks,[])
  files.tracks = frames(3,10350).tracks
  await feed.poll('tracks')
  assert.deepEqual(feed.snapshot.tracks,[])
  files.tracks = frames(4,10350).tracks
  await feed.poll('tracks')
  assert.equal(feed.snapshot.tracksSequence,4)
})

test('partial rollback fences both the file and a delayed pre-loss publication',async t=>{
  for (const loss of ['expiry','malformed']) {
    const {feed,files,advance} = await fixture(t)
    advance(1250)
    files.tracks = frames(2,11250).tracks
    advance(loss === 'expiry' ? 1800 : 10,-1200)
    if (loss === 'malformed') files.transport = null
    await feed.poll('transport')
    assert.equal(feed.snapshot.transport,null)
    advance(250)
    files.transport = frames(2,10300).transport
    await feed.poll('transport')
    advance(1000)
    await feed.poll('tracks')
    assert.deepEqual(feed.snapshot.tracks,[])
    files.tracks = frames(7,11251).tracks
    await feed.poll('tracks')
    assert.deepEqual(feed.snapshot.tracks,[])
    files.tracks = frames(8,11300).tracks
    await feed.poll('tracks')
    assert.equal(feed.snapshot.tracksSequence,8)
  }
})

test('unchanged reconnect file does not authorize a delayed pre-loss write',async t=>{
  const {feed,files,advance} = await fixture(t)
  advance(260,-1000)
  assert.equal(feed.snapshot.transport,null)
  advance(1100)
  files.transport = frames(2,10100).transport
  await feed.poll('transport')
  await feed.poll('tracks')
  advance(250)
  files.tracks = frames(2,10250).tracks
  await feed.poll('tracks')
  assert.deepEqual(feed.snapshot.tracks,[])
  files.tracks = frames(3,10350).tracks
  await feed.poll('tracks')
  assert.equal(feed.snapshot.tracksSequence,3)
})

test('reentrant disposal cannot suppress withdrawal for later listeners',async t=>{
  for (const action of ['dispose','stop','expire']) {
    const {feed,advance} = await fixture(t)
    const seen = []
    feed.subscribe(s=>{ if (!s.transport) feed.dispose() })
    feed.subscribe(s=>seen.push(s.tracksSequence))
    if (action === 'expire') {
      advance(3000)
      feed.expire()
    } else feed[action]()
    assert.deepEqual(seen,[1,null],action)
    assert.equal(feed.listeners.size,0)
  }
})

test('subscription cannot outlive disposal triggered by snapshot expiry',async t=>{
  const {feed,advance} = await fixture(t)
  feed.subscribe(s=>{ if (!s.tracks.length) feed.dispose() })
  advance(1000)
  assert.throws(()=>feed.subscribe(()=>{}),/Disposed/)
  assert.equal(feed.listeners.size,0)
})
