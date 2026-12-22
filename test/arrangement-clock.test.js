'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const ArrangementClock = require('../lib/arrangement-clock')

function fixture() {
  const interpreter = () => ({process:{stdin:{writable:true}, killed:false, exitCode:null, signalCode:null}})
  let current = interpreter(), frame
  const token = 'a'.repeat(32)
  const api = {version:1,snapshot:()=>frame}
  const owner = {session:current, token, bridge:{expectedToken:token}, transport:{api}}
  const providers = new Set([{api}])
  const host = {packages:{getActivePackage:name=>
    ({mainModule:name==='tidalcycles' ? {repl:{ghci:current}} : owner})}}
  const result = {start:160,cycles:160}
  const sample = (sequence,cycle,overrides={}) => {
    frame = {version:1,session:'p-123-'+owner.token,publisher:null,sequence,
      cycle,sampledAt:Date.now(),span:160,...overrides}
    owner.snapshot = {...frame,status:'online'}
    owner.livePosition = {pass:Math.floor(cycle/160)+1,start:Math.floor(cycle/160)*160,
      current:cycle%160,span:160}
  }
  const clock = new ArrangementClock(host,providers)
  return {clock,owner,providers,api,result,sample,read:()=>clock.read(result),
    disconnect:()=>{frame=null},current:()=>current,
    restart:()=>{current=interpreter();owner.session=current;owner.token='b'.repeat(32);
      owner.bridge.expectedToken=owner.token}}
}

test('reads absolute half-open range and validated Clock pass, including reset', () => {
  const f=fixture()
  f.sample(0,159.9)
  assert.equal(f.read(),null)
  f.sample(1,160)
  assert.deepEqual(f.read(),{cycle:160,pass:2})
  assert.deepEqual(f.read(),{cycle:160,pass:2})
  f.sample(2,319.99)
  assert.deepEqual(f.read(),{cycle:319.99,pass:2})
  f.sample(3,320)
  assert.equal(f.read(),null)
  f.sample(4,0)
  assert.equal(f.read(),null)
  f.sample(5,160.25)
  assert.deepEqual(f.read(),{cycle:160.25,pass:2})
  f.owner.livePosition={...f.owner.livePosition,pass:5}
  assert.deepEqual(f.read(),{cycle:160.25,pass:null})
  f.owner.livePosition=null
  assert.deepEqual(f.read(),{cycle:160.25,pass:null})
})

test('old, regressed, duplicate after disconnect and future Clock frames hide playhead', () => {
  const f=fixture()
  f.sample(10,161)
  assert.ok(f.read())
  const prior = f.owner.snapshot.sampledAt
  f.disconnect()
  assert.equal(f.read(),null)
  f.sample(10,161,{sampledAt:prior})
  assert.equal(f.read(),null)
  f.sample(9,161)
  assert.equal(f.read(),null)
  f.sample(11,162,{sampledAt:Date.now()-4000})
  assert.equal(f.read(),null)
  f.sample(11,162,{sampledAt:Date.now()+1000})
  assert.equal(f.read(),null)
  f.sample(11,162)
  assert.deepEqual(f.read(),{cycle:162,pass:2})
})

test('provider, registration and interpreter must match; explicit preload is needed after restart', () => {
  const f=fixture()
  f.sample(0,160)
  const originalEntry = [...f.providers][0]
  f.providers.add({api:f.api})
  assert.equal(f.read(),null)
  f.providers.clear()
  f.providers.add(originalEntry)
  f.owner.bridge.expectedToken='x'
  assert.equal(f.read(),null)
  f.owner.bridge.expectedToken=f.owner.token
  f.sample(1,160)
  assert.ok(f.read())
  f.restart()
  f.sample(0,160)
  assert.equal(f.read(),null)
  f.clock.reset()
  assert.deepEqual(f.read(),{cycle:160,pass:2})
  f.current().process.exitCode=0
  assert.equal(f.read(),null)
})

test('explicit preload binds already-valid session during renderer even if outside score range', () => {
  const f=fixture()
  f.sample(0,0)
  f.clock.reset()
  f.owner.token='c'.repeat(32)
  f.owner.bridge.expectedToken=f.owner.token
  f.sample(1,160)
  assert.equal(f.read(),null)
  f.clock.reset()
  assert.ok(f.read())
})

test('preload ignores an exited interpreter while waiting for the first live session', () => {
  const f=fixture()
  f.current().process.exitCode=1
  f.clock.reset()
  assert.equal(f.read(),null)
  f.restart()
  f.sample(0,160)
  assert.deepEqual(f.read(),{cycle:160,pass:2})
})

test('validated terminal cues stay in view when the half-open playhead exits',()=>{
  const f=fixture()
  const Arrangement=require('../lib/arrangement')
  const view={
    result:{start:0,cycles:512,cues:[{cycle:0},{cycle:512}]},
    panel:{isVisible:()=>true},zoom:1,contentWidth:1024,
    scroll:{scrollLeft:0,clientWidth:1024},clockPosition:{},playhead:{style:{}},
    getClock:result=>f.clock.read(result),
    focusCues:cycle=>{view.focus=cycle}
  }
  for(const [seq,cycle,focus,hidden] of [[0,511.9,511.9,false],[1,512,512,true],
    [2,512.2,512,true],[3,0,0,false],[4,513,512,true]]){
    f.sample(seq,cycle)
    Arrangement.prototype.updateClock.call(view)
    assert.equal(view.playhead.hidden,hidden)
    assert.equal(view.focus,focus)
  }
  f.disconnect()
  Arrangement.prototype.updateClock.call(view)
  assert.equal(view.playhead.hidden,true)
  assert.equal(view.focus,0)
})
