const test = require('node:test')
const assert = require('node:assert/strict')
const ClockLink = require('../../lib/clock-link')

test('requires a unique current witness, ignores callbacks after disposal and fences reconnect',()=>{
  const session = 'p-42-'+'a'.repeat(32)
  const child = {}
  const transport = {session,beatsPerCycle:4}
  const feed = {child,session,snapshot:{transport,tracks:[]},offlineSince:0}
  const s = {version:1,session:'p-42-'+'b'.repeat(32),sequence:0,publisher:session,
    bpm:120,cycle:1,sampledAt:Date.now()-50,beatsPerCycle:4,span:1.125}
  let last, callback, count=0
  const view = {link(){},receive(value){
    last = value.transport
    if (++count>20) throw Error('recursive refresh')
    link.refresh()
  }}
  const link = new ClockLink(view,{launch:{pid:42},child,token:session,service:{feed}})
  link.receive(feed.snapshot)
  link.consume({version:0,subscribe(){assert.fail()}})
  assert.equal(last,transport)
  const api = {version:1,snapshot:()=>({...s}),subscribe(fn){callback=fn;return {dispose(){}}}}
  const first = link.consume(api)
  assert.deepEqual(last,s)
  assert.equal(count,2)
  const second = link.consume(api)
  assert.equal(last,transport)
  second.dispose()
  assert.deepEqual(last,s)
  feed.snapshot = {transport:null,tracks:[]}
  link.receive(feed.snapshot)
  assert.equal(last,null)
  feed.offlineSince = s.sampledAt+1
  feed.snapshot = {transport,tracks:[]}
  link.receive(feed.snapshot)
  assert.equal(last,transport)
  s.sampledAt = Date.now()
  s.sequence++
  callback()
  assert.deepEqual(last,s)
  s.beatsPerCycle = 5
  callback()
  assert.equal(last,transport)
  first.dispose()
  s.beatsPerCycle = 4
  callback()
  assert.equal(last,transport)
})
