const test = require('node:test')
const assert = require('node:assert/strict')
const {layout,current,anchor,page,lengthInCycles,viewport} = require('../lib/geometry')
const {frames} = require('./frames')
const windowAt = require('../lib/windows')
const {transport} = frames()

test('absolute rows do not restart at a display boundary',()=>{
  const parts = [
    {start:0,cycles:Array(8).fill([['bd',0]]).concat(Array(4).fill([['bd',0],['bd',.5]]))},
    {start:4,cycles:Array(8).fill([['cp',0]])},
    {start:8,cycles:Array(8).fill([['hh',0]])}
  ]
  const rows = parts.map(p=>layout(p,0,20))
  assert.deepEqual(rows.map(r=>current(r.blocks,9.5).label),['bd*2','cp','hh'])
  assert.deepEqual(rows.map(r=>current(r.blocks,9.5).end-9.5),[2.5,2.5,6.5])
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
  assert.ok(Math.abs(page(32.999999,1.1)-31.9)<1e-12)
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

test('full arrangement preserves gaps and exact raw rhythm runs',()=>{
  const {blocks,known}=layout({start:67,cycles:[[['sh',0]],[['sh',0]],[]]},0,160)
  assert.equal(known,3)
  assert.deepEqual(blocks.map(b=>[b.at,b.end,b.kind]),[[0,67,'unknown'],[67,69,'sample'],[69,70,'rest'],[70,160,'unknown']])
  assert.deepEqual(blocks[1].cells.map(c=>c.cycle),[67,68])
  const cells=[[['rolandtr808bd',0]],[['bd',0]],[['bd',0]],[['bd',0]],[],[],null]
  const split=layout({start:0,cycles:cells},0,7,c=>({start:Math.floor(c/3)*3,end:Math.floor(c/3)*3+3})).blocks
  assert.deepEqual(split.map(b=>[b.at,b.end,b.label]),[[0,1,'bd'],[1,3,'bd'],[3,4,'bd'],[4,6,'—'],[6,7,'?']])
  assert.equal(layout({start:0,cycles:[[ ['sd',-1] ]]},.5,.5).blocks[0].kind,'unknown')
})

test('full and zoomed view remain absolute and stable between boundaries',()=>{
  assert.deepEqual(viewport(67.94,160,null),{start:0,length:160})
  assert.deepEqual(viewport(240,160,null),{start:160,length:160})
  assert.deepEqual(viewport(240,160,40),{start:240,length:40})
  assert.deepEqual(viewport(241,160,40),{start:240,length:40})
  assert.deepEqual(viewport(320,160,40,240),{start:240,length:40})
  assert.deepEqual(viewport(1,1e9,null),{start:0,length:1e9})
})

test('a complete cycle crossing a fractional section boundary cannot merge',()=>{
  const {blocks}=layout({start:5,cycles:[[ ['bd',0] ],[['bd',0]]]},4.5,4.5,
    cycle=>windowAt({span:4.5,cycle},'passes',2))
  assert.deepEqual(blocks.filter(b=>b.cycle!=null).map(b=>[b.at,b.end,b.kind]),[[5,6,'sample'],[6,6.5,'sample'],[6.5,7,'unknown']])
})

test('fractional sections preserve raw tuples and bound pathological splitting',()=>{
  const raw=[['bd',0],['hh',.75],['sd',-1]]
  const {blocks,known}=layout({start:0,cycles:[raw]},0,1,c=>({start:0,end:c<.5?.5:1}))
  assert.deepEqual(blocks.map(b=>b.events),[[['bd',0],['sd',-1]],[['hh',.75]]])
  assert.ok(blocks.every(b=>b.cells[0].rawEvents===raw))
  assert.equal(known,1)
  const tiny=layout({start:0,cycles:[raw]},0,1,c=>({start:c,end:c+1e-6}))
  assert.equal(tiny.blocks.length,129)
  assert.equal(tiny.blocks.at(-1).kind,'unknown')
  assert.equal(tiny.blocks.at(-1).end,1)
})

test('fractional pass origins agree with Clock at raw products and around edges',()=>{
  for (const span of [.3,10.1,1.1]) {
    const edge=3*span
    for (const cycle of [edge,edge-.000001,edge+.000001,edge+span/2]) {
      const expected=windowAt({span,cycle},'passes',100)
      const visible=viewport(cycle,span,null)
      assert.equal(visible.start,expected.start)
      assert.ok(visible.start<=cycle && cycle<visible.start+visible.length)
    }
    const previous=edge-Number.EPSILON*edge
    assert.ok(page(previous,span)<=previous)
  }
})
