const test = require('node:test')
const assert = require('node:assert/strict')
const {layout,current,anchor,page,lengthInCycles} = require('../lib/geometry')
const {frames} = require('./frames')
const {transport} = frames()

test('absolute rows do not restart at a display boundary',()=>{
  const parts = [
    {start:0,cycles:Array(8).fill([['bd',0]]).concat(Array(4).fill([['bd',0],['bd',.5]]))},
    {start:4,cycles:Array(8).fill([['cp',0]])},
    {start:8,cycles:Array(8).fill([['hh',0]])}
  ]
  const rows = parts.map(p=>layout(p,0,20))
  assert.deepEqual(rows.map(r=>current(r.blocks,9.5).label),['bd*2','cp','hh'])
  assert.deepEqual(rows.map(r=>current(r.blocks,9.5).end-9.5),[.5,.5,.5])
  assert.deepEqual(parts.map(p=>current(layout(p,20,20).blocks,20).label),['?','?','?'])
  assert.equal(current(rows[0].blocks,-.5),undefined)
  assert.equal(current(rows[0].blocks,8).label,'bd*2')
  assert.equal(current(rows[0].blocks,12).label,'?')
  assert.equal(current(rows[0].blocks,20),undefined)
})
test('fractional pages clip both edges and retain the absolute cycle',()=>{
  const clipped = {start:32,cycles:[[['bd',0],['hh',.75]]]}
  assert.equal(layout(clipped,32.5,16).blocks[0].label,'hh@0.75')
  assert.equal(layout(clipped,32.5,.2).blocks[0].label,'?')
  assert.equal(page(33,1.1),33)
  assert.equal(page(32.999999,1.1),31.9)
  assert.equal(page(-.4,20),0)
  const {blocks} = layout({start:0,cycles:[[],[],[]]},.5,2)
  assert.deepEqual(blocks.map(b=>b.width),[.25,.5,.25])
  assert.equal(current(blocks,2.4).cycle,2)
  assert.equal(current(blocks,2.4).end,2.5)
})
test('anchor charges sample age once and replaces tempo and phase',()=>{
  assert.equal(anchor(transport,10500,100)(600),13.75)
  assert.equal(anchor({...transport,bpm:300,cycle:0},10000,600)(1600),1.25)
})
test('minutes convert only with transport; invalid or unbounded spans fail',()=>{
  for (const text of ['1.5','01:30']) assert.equal(lengthInCycles(text,'Minutes',transport),45)
  assert.equal(lengthInCycles('1.5','Cycles',null),1.5)
  for (const text of ['0','-2','3:60','1:2','NaN','10e3','200','']) assert.throws(()=>lengthInCycles(text,'Minutes',transport))
  assert.throws(()=>lengthInCycles('1','Minutes',null))
})
