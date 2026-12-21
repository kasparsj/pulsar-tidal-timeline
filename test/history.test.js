'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const View = require('../lib/view')
const {layout,current} = require('../lib/geometry')
const bd = [['bd',0]], sd = [['sd',0]]

function fixture(length=32) {
  const view = Object.assign(Object.create(View.prototype),{
    length, detail:{}, body:{replaceChildren(){}}, paint(){}
  })
  let sequence = 0
  function send(cycle,cycles,start=Math.floor(cycle),session='one',tracksSequence=++sequence) {
    const sampledAt = Date.now()
    const transport = {session,cycle,sampledAt,bpm:120,beatsPerCycle:4}
    view.receive({transport,tracks:cycles ? [{id:1,start,cycles}] : [],tracksSequence,tracksSampledAt:sampledAt})
  }
  function at(cycle) {
    return current(layout(view.tracks[0],cycle,1).blocks,cycle)
  }
  return {view,send,at}
}

test('rolling previews never fill unseen cycles, including on a transport-only tick',()=>{
  const {send,at,view} = fixture()
  send(13,[bd,[],bd])
  send(14,[[],sd])
  assert.equal(at(13).observed,true)
  assert.equal(at(15).label,'sd')
  send(16,[[],sd],14,'one',2)
  assert.equal(at(15).kind,'unknown')
  send(16,[bd])
  assert.deepEqual([13,14,15,16].map(c=>at(c).label),['bd','—','?','bd'])
  assert.equal(at(16).observed,false)
  assert.equal(at(14).observed,true)
  assert.equal(layout(view.tracks[0],13,2).known,2)
})

test('latest edit wins, observed runs stop at preview, hush withdraws current only',()=>{
  const {send,at,view} = fixture()
  send(2,[bd])
  send(2.5,[sd])
  send(3,[sd,sd])
  assert.deepEqual(layout(view.tracks[0],2,3).blocks.map(b=>[b.label,b.observed]),[['sd',true],['sd',false]])
  send(3.2,null)
  assert.equal(at(2).label,'sd')
  assert.equal(at(3).kind,'unknown')
  send(4,[bd])
  send(4.5,[null])
  send(5,[bd])
  assert.equal(at(4).kind,'unknown')
  send(5,null,5,'one',null)
  assert.deepEqual(view.tracks,[])
})

test('wrap in either channel order excludes prior pass, retains new first cell',()=>{
  for (const tracksFirst of [true,false]) {
    const {send,at} = fixture(4)
    send(3,[sd,sd])
    if (tracksFirst) send(3.9,[bd],4)
    else send(4,[sd,sd],3,'one',1)
    send(4,[bd],4,'one',2)
    send(5,[sd])
    assert.equal(at(3).kind,'unknown')
    assert.equal(at(4).label,'bd')
  }
})

test('rewind rejects cached frames, domain, owner and disconnect invalidate history',()=>{
  const {send,at,view} = fixture()
  send(5,[bd])
  send(6,[sd])
  send(2,[sd],6,'one',2)
  assert.deepEqual(view.tracks,[])
  send(3,[bd])
  send(4,[sd],4,'two')
  assert.equal(at(3).kind,'unknown')
  view.length=16
  send(5,[sd],5,'two')
  assert.equal(at(4).kind,'unknown')
  view.receive({transport:null,tracks:[]})
  send(6,[bd],6,'two')
  assert.equal(at(5).kind,'unknown')
})

test('large Clock passes retain only 512 past cycles and sparse gaps',()=>{
  const {send,at} = fixture(1e9)
  for (let i=0;i<=513;i++) send(i,[bd])
  assert.equal(at(0).kind,'unknown')
  assert.equal(at(1).observed,true)
  send(999999998,[sd])
  assert.equal(at(513).kind,'unknown')
})

test('fractional pass drops crossing samples, pinned navigation never changes history',()=>{
  const {send,view,at} = fixture(4.5)
  send(3,[bd])
  send(4.2,[sd])
  view.updateTracks(4.6)
  assert.equal(at(3).kind,'unknown')
  send(5,[bd])
  assert.equal(at(4).kind,'unknown')
  send(6,[sd])
  view.follow=false
  view.pin=2
  view.updateTracks(6)
  assert.equal(at(5).observed,true)
})

test('a replaced publisher cannot carry a cached frame into the new session',()=>{
  const {send,view} = fixture()
  send(2,[bd])
  const transport = {...view.transport,publisher:'other'}
  view.receive({transport,tracks:view.history.preview,tracksSequence:1})
  assert.deepEqual(view.tracks,[])
})

test('hush withdraws only the current cycle when transport lags a boundary',()=>{
  for (const order of ['tracks first','transport first','empty first']) {
    const {view,send,at} = fixture()
    send(13.95,[bd,sd])
    if (order==='tracks first') send(13.95,[sd],14)
    if (order==='transport first') send(14.05,[bd,sd],13,'one',1)
    const transport = view.transport
    view.receive({transport,tracks:[],tracksSequence:3,tracksSampledAt:transport.sampledAt+200})
    view.updateTracks(14.05)
    assert.equal(at(13).label,'bd')
    assert.equal(at(14).kind,'unknown')
  }
})

test('a hush sampled before the boundary has the same effect in both delivery orders',()=>{
  for (const emptyFirst of [true,false]) {
    const {view} = fixture()
    const before = {session:'one',cycle:13.9,sampledAt:1000,bpm:120,beatsPerCycle:4}
    const after = {...before,cycle:14.05,sampledAt:1300}
    const sample = {tracks:[{id:1,start:13,cycles:[bd]}],tracksSequence:1,tracksSampledAt:1000}
    const empty = {tracks:[],tracksSequence:2,tracksSampledAt:1100}
    view.receive({transport:before,...sample})
    if (emptyFirst) view.receive({transport:before,...empty})
    else view.receive({transport:after,...sample})
    view.receive({transport:after,...empty})
    assert.deepEqual(view.tracks,[])
  }
})
