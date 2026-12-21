'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const {layout,current,rhythm} = require('../../lib/geometry')
const windowAt = require('../../lib/windows')
const View = require('../../lib/view')
const ClockLink = require('../../lib/clock-link')
const clock = require('../../../pulsar-tidal-clock/lib/position')

test('production Clock window parity and exact change within the window',()=>{
  for (const span of [160,32.5,.3,161]) for (const width of [16,32,'8 16 8 32']) {
    const plan = clock.sectionPlan(width)
    for (const cycle of [-1,0,.25,8,15.75,16,128,144,152,159.99,160,240,320,span*3]) {
      const p = clock.position(cycle,{bpm:128,beatsPerCycle:4},span,'passes')
      const s = plan.at(p.current)
      const end = Math.min(span,s.end)
      assert.deepEqual(windowAt({span,cycle},'passes',width),{cycle,pass:p.pass,index:s.index,
        count:plan.count(span),start:p.start+s.start,end:p.start+end,remaining:end-p.current})
    }
  }
  const four = [0,.25,.5,.75].map(x=>['doepferms404bd',x])
  const row = {start:144,cycles:Array(8).fill(four).concat(Array(8).fill([['doepferms404bd',0]]))}
  const blocks = layout(row,144,16).blocks
  assert.equal(current(blocks,151.99).label,'bd*4')
  assert.equal(current(blocks,152).label,'bd')
  assert.equal(current(layout(row,304,16).blocks,312).label,'?')
  assert.equal(current(layout(row,143.5,2).blocks,143.75).label,'?')
})

test('layered and irregular onsets, held, rest, unknown and full sample detail',()=>{
  assert.equal(rhythm([['bd',0],['bd',.5]]).label,'bd*2')
  assert.equal(rhythm([['rolandtr808hh',0],['rolandtr808hh',.5],['sd',.25]]).label,'hh*2 + sd@0.25')
  assert.equal(rhythm([['sd',-1]]).label,'sd hold')
  assert.equal(rhythm([]).label,'—')
  assert.equal(rhythm(null).label,'?')
  assert.match(rhythm([['rolandtr808hh',0]]).detail,/rolandtr808hh/)
  assert.equal(rhythm([['bd',0],['bd',0]]).label,'bd@0,0')
})

// The DOM fixture implements the narrow element surface used by View. It
// checks generated content and keyboard state without a browser process.
class Element {
  constructor(tag) {
    this.tag=tag; this.children=[]; this.attributes={}
    this.style={setProperty:(name,value)=>{this.style[name]=value}}
    this.classList={add:()=>{},remove:()=>{}}
    this.textContent=''; this.listeners={}
  }
  appendChild(el){el.parentNode=this;this.children.push(el)}
  replaceChildren(){this.children=[]}
  contains(el){return this===el||this.children.some(c=>c.contains(el))}
  get previousElementSibling(){return this.parentNode?.children[this.parentNode.children.indexOf(this)-1]}
  get nextElementSibling(){return this.parentNode?.children[this.parentNode.children.indexOf(this)+1]}
  get firstElementChild(){return this.children[0]}
  get lastElementChild(){return this.children.at(-1)}
  setAttribute(k,v){this.attributes[k]=v}
  getAttribute(k){return this.attributes[k]}
  removeAttribute(k){delete this.attributes[k]}
  addEventListener(k,fn){this.listeners[k]=fn}
  closest(selector){return this.className?.split(' ').includes(selector.slice(1))?this:this.parentNode?.closest(selector)}
  focus(){global.document.activeElement=this}
}

test('view uses fresh Clock window settings, absolute preview, keyboard and withdrawal',t=>{
  const original = {document:global.document,atom:global.atom,requestAnimationFrame:global.requestAnimationFrame,cancelAnimationFrame:global.cancelAnimationFrame}
  t.after(()=>Object.assign(global,original))
  global.document={activeElement:null,createElement:tag=>new Element(tag)}
  global.requestAnimationFrame=()=>1
  global.cancelAnimationFrame=()=>{}
  const settings = {'pulsar-tidal-clock.endBehavior':'passes','pulsar-tidal-clock.cyclesPerSection':16}
  global.atom={config:{get:key=>settings[key]}}
  const child={}, session='p-42-'+'a'.repeat(32)
  const frame={version:1,session:'p-42-'+'b'.repeat(32),publisher:session,sequence:1,
    beatsPerCycle:4,bpm:128,cycle:240,span:160,sampledAt:Date.now()}
  const tracks=[{id:16,start:240,cycles:[[['bd',0],['bd',.5]],[],null,[['sd',-1]],[['hh',0],['sd',.25]]]}]
  const feed={child,session,offlineSince:0,snapshot:{transport:{...frame,session},
    tracks,tracksSequence:1,tracksSampledAt:Date.now()}}
  const view=new View(20)
  const link=new ClockLink(view,{launch:{pid:42},child,token:session,service:{feed}})
  link.consume({version:1,snapshot:()=>frame,subscribe:()=>({dispose(){}})})
  view.show(true)
  view.clock=()=>240
  view.paint()
  assert.match(view.window.textContent,/Window 6\/10/)
  assert.match(view.window.textContent,/16.00 cycles left/)
  assert.equal(view.rows[0].rhythm.textContent,'bd*2')
  assert.equal(view.start,160)
  assert.equal(view.span,160)
  const blocks=view.rows[0].blocks
  assert.equal(blocks[0].label,'?')
  assert.equal(blocks[2].label,'—')
  assert.equal(blocks[3].label,'?')
  assert.match(view.freshness.textContent,/Sampled controls/)
  const marks=b=>b.el.children.filter(e=>e.className==='tt-hit'||e.className==='tt-held')
  assert.deepEqual(marks(blocks[1]).map(e=>e.style.left),['0%','50%'])
  assert.equal(marks(blocks[4])[0].className,'tt-held')
  assert.deepEqual(marks(blocks[5]).map(e=>e.style.top),['0%','50%'])
  assert.deepEqual(marks(blocks[5]).map(e=>e.style.left),['0%','25%'])
  const first=blocks[1].el
  first.focus()
  view.body.onkeydown({target:first,key:'ArrowRight',preventDefault(){},stopPropagation(){}})
  assert.equal(global.document.activeElement,blocks[2].el)
  assert.equal(blocks[2].el.tabIndex,0)
  assert.equal(view.follow,false)
  assert.equal(view.pin,160)
  settings['pulsar-tidal-clock.cyclesPerSection']=32
  link.refresh()
  assert.match(view.window.textContent,/Window 3\/5/)
  assert.equal(view.rows[0].meter.style.transform,'scaleX(0.5)')
  view.link({...frame,span:640},{mode:'passes',width:32})
  assert.equal(view.linkHint,'640 cycles')
  assert.equal(view.length,640)
  settings['pulsar-tidal-clock.endBehavior']='overtime'
  link.refresh()
  assert.equal(view.window.textContent,'Clock windows unavailable')
  feed.snapshot={transport:feed.snapshot.transport,tracks:[],tracksSequence:null}
  link.receive(feed.snapshot)
  assert.equal(view.rows.length,0)
  assert.match(view.hint.textContent,/expired/)
  assert.equal(view.freshness.textContent,'')
})

test('publisher replacement resets absolute pins and discards previous transport anchor',t=>{
  const original = {document:global.document,requestAnimationFrame:global.requestAnimationFrame,cancelAnimationFrame:global.cancelAnimationFrame}
  t.after(()=>Object.assign(global,original))
  global.document={activeElement:null,createElement:tag=>new Element(tag)}
  global.requestAnimationFrame=()=>1
  global.cancelAnimationFrame=()=>{}
  const view=new View(20)
  const frame={session:'clock',publisher:'a',span:160,cycle:240,bpm:128,beatsPerCycle:4,sampledAt:Date.now()}
  const settings={mode:'passes',width:16}
  const receive=transport=>view.receive({transport,tracks:[],tracksSequence:null})
  view.link(frame,settings)
  receive(frame)
  view.show(true)
  view.clock=()=>240
  view.paint()
  view.pan(1)
  assert.equal(view.follow,false)
  const replacement={...frame,publisher:'b'}
  view.clock=()=>{throw Error('previous owner anchor must not be used')}
  view.link(replacement,settings)
  receive(replacement)
  assert.equal(view.follow,true)
  assert.equal(view.pin,null)
  assert.equal(view.start,160)
  const invalid={...replacement,span:1e-20}
  view.link(invalid,settings)
  receive(invalid)
  assert.equal(view.length,20)
  assert.match(view.linkHint,/span unavailable/)
  assert.equal(view.window.textContent,'Clock windows unavailable')
  view.link(null,null)
  receive({...frame,session:'native'})
  view.pan(1)
  view.clock=()=>{throw Error('previous owner anchor must not be used')}
  receive({...frame,session:'native',publisher:'b'})
  assert.equal(view.follow,true)
  assert.equal(view.pin,null)
})

test('large absolute ranges preserve density, coverage and keyboard endpoints',t=>{
  const original = {document:global.document,requestAnimationFrame:global.requestAnimationFrame,cancelAnimationFrame:global.cancelAnimationFrame}
  t.after(()=>Object.assign(global,original))
  global.document={activeElement:null,createElement:tag=>new Element(tag)}
  global.requestAnimationFrame=()=>1
  global.cancelAnimationFrame=()=>{}
  const view=new View(20)
  view.axis.clientWidth=600
  const tracks=[{id:1,start:999999997,cycles:[[ ['bd',0] ],[],null]}]
  const frame={session:'clock',publisher:'a',span:1e9,cycle:999999998,bpm:128,beatsPerCycle:4,sampledAt:Date.now()}
  view.link(frame,{mode:'passes',width:16})
  view.receive({transport:frame,tracks,tracksSequence:1,tracksSampledAt:frame.sampledAt})
  view.clock=()=>frame.cycle
  view.show(true)
  const find=(element,cls)=>[...(element.className?.split(' ').includes(cls)?[element]:[]),...element.children.flatMap(child=>find(child,cls))]
  const density=find(view.body,'tt-density')
  assert.deepEqual(density.map(e=>e.className),['tt-density tt-density-sample','tt-density tt-density-rest'])
  assert.ok(density.every(e=>e.getAttribute('aria-hidden')==='true'))
  assert.equal(view.rows[0].blocks[1].width,1e-9)
  assert.equal(find(view.body,'tt-coverage')[0].textContent,'2/2 known')
  assert.equal(find(view.body,'tt-extent')[0].textContent,'[999999997,1000000000)')
  const first=view.rows[0].blocks[1].el
  const key=(target,key)=>view.body.onkeydown({target,key,preventDefault(){},stopPropagation(){}})
  key(first,'End')
  assert.ok(view.selection.cycle<1e9 && view.selection.cycle>=999999999)
  const last=view.rows[0].blocks.at(-1).el
  last.getBoundingClientRect=()=>({left:0,width:1})
  view.body.onclick({target:last,clientX:1})
  assert.ok(view.selection.cycle<1e9 && view.selection.cycle>=999999999)
  view.pan(1)
  view.paint()
  assert.equal(find(view.body,'tt-coverage')[0].textContent,'0/2 known')
  assert.equal(find(view.body,'tt-extent')[0].textContent,'[999999997,1000000000)')
})

test('section label spacing is bounded while nearby section lines remain',t=>{
  const original = {document:global.document,requestAnimationFrame:global.requestAnimationFrame,cancelAnimationFrame:global.cancelAnimationFrame}
  t.after(()=>Object.assign(global,original))
  global.document={activeElement:null,createElement:tag=>new Element(tag)}
  global.requestAnimationFrame=()=>1
  global.cancelAnimationFrame=()=>{}
  const view=new View(160)
  view.axis.clientWidth=640
  const frame={session:'clock',publisher:'a',span:160,cycle:0,bpm:128,beatsPerCycle:4,sampledAt:Date.now()}
  const tracks=[{id:1,start:0,cycles:[[]]}]
  view.link(frame,{mode:'passes',width:'1 1 1 157'})
  view.receive({transport:frame,tracks,tracksSequence:1,tracksSampledAt:frame.sampledAt})
  view.clock=()=>0
  view.show(true)
  const labels=()=>view.axis.children.filter(e=>e.className==='tt-section-marker')
  assert.equal(labels().length,1)
  const lane=view.body.children[0].children[1]
  assert.equal(lane.children.filter(e=>e.className==='tt-section-line').length,4)
  const huge={...frame,span:1e9}
  view.link(huge,{mode:'passes',width:'1 1 1 157'})
  view.receive({transport:huge,tracks,tracksSequence:2,tracksSampledAt:huge.sampledAt})
  let last=0
  for (const label of labels()) {
    const x=parseFloat(label.style.left)*6.4
    const width=14+(label.textContent.length-1)*7
    assert.ok(x>=last-1e-7 && x+width<=640+1e-7)
    last=x+width
  }
  assert.ok(labels().length<=17)
})

test('representable sub-millicycle spans and clipped raw detail remain usable',t=>{
  const original = {document:global.document,requestAnimationFrame:global.requestAnimationFrame,cancelAnimationFrame:global.cancelAnimationFrame}
  t.after(()=>Object.assign(global,original))
  global.document={activeElement:null,createElement:tag=>new Element(tag)}
  global.requestAnimationFrame=()=>1
  global.cancelAnimationFrame=()=>{}
  const view=new View(20)
  view.axis.clientWidth=600
  const tracks=[{id:1,start:240,cycles:[[ ['bd',0],['hh',.75],['sd',-1] ]]}]
  const frame={session:'clock',publisher:'a',span:.0005,cycle:240.0001,bpm:128,beatsPerCycle:4,sampledAt:Date.now()}
  view.link(frame,{mode:'passes',width:16})
  view.receive({transport:frame,tracks,tracksSequence:1,tracksSampledAt:frame.sampledAt})
  view.clock=()=>frame.cycle
  view.show(true)
  assert.equal(view.length,.0005)
  assert.match(view.range.textContent,/0.0005 cycles/)
  assert.match(view.window.textContent,/Window 1\/1/)
  const row=view.rows[0]
  assert.match(view.cellDetail(1,row.blocks[0],240.0001),/full sampled cycle.*hh @ 0.75/)
  assert.match(view.cellDetail(1,row.blocks[0],240.0001),/sd held/)
  const key=(target,key)=>view.body.onkeydown({target,key,preventDefault(){},stopPropagation(){}})
  key(row.blocks[0].el,'End')
  assert.ok(view.selection.cycle>=view.start && view.selection.cycle<view.start+view.span)
  const fraction={...frame,span:4.5,cycle:6.25}
  const split=[{id:1,start:6,cycles:[[ ['bd',0],['hh',.75] ]]}]
  view.link(fraction,{mode:'passes',width:2})
  view.receive({transport:fraction,tracks:split,tracksSequence:2,tracksSampledAt:fraction.sampledAt})
  view.clock=()=>fraction.cycle
  view.paint()
  const first=view.rows[0].blocks.find(b=>b.at===6)
  key(first.el,'ArrowRight')
  assert.equal(view.selection.cycle,6.5)
  key(global.document.activeElement,'ArrowLeft')
  assert.equal(view.selection.cycle,6)
})

test('fractional pages show the playhead and first section for standalone and Clock',t=>{
  const original = {document:global.document,requestAnimationFrame:global.requestAnimationFrame,cancelAnimationFrame:global.cancelAnimationFrame}
  t.after(()=>Object.assign(global,original))
  global.document={activeElement:null,createElement:tag=>new Element(tag)}
  global.requestAnimationFrame=()=>1
  global.cancelAnimationFrame=()=>{}
  for (const linked of [true,false]) for (const span of [.3,10.1]) {
    const view=new View(span,'100')
    view.axis.clientWidth=640
    let sequence=0
    const edge=3*span
    for (const cycle of [edge,edge-.000001,edge+.000001,edge+span/2,edge+.07]) {
      const frame={session:'clock',publisher:'a',span,cycle,bpm:128,beatsPerCycle:4,sampledAt:Date.now()}
      const tracks=[{id:1,start:Math.floor(cycle),cycles:[[]]}]
      if (linked) view.link(frame,{mode:'passes',width:100})
      view.receive({transport:frame,tracks,tracksSequence:++sequence,tracksSampledAt:frame.sampledAt})
      view.clock=()=>cycle
      view.show(true)
      assert.equal(view.length,span)
      assert.equal(view.head.hidden,false)
      const labels=view.axis.children.filter(e=>e.className==='tt-section-marker')
      assert.equal(labels.length,1)
      assert.equal(labels[0].style.left,'0%')
      assert.match(view.window.textContent,/Window 1\/1/)
    }
  }
})

test('grid Home restores current full range while pointer departure clears stale detail',t=>{
  const original = {document:global.document,requestAnimationFrame:global.requestAnimationFrame,cancelAnimationFrame:global.cancelAnimationFrame}
  t.after(()=>Object.assign(global,original))
  global.document={activeElement:null,createElement:tag=>new Element(tag)}
  global.requestAnimationFrame=()=>1
  global.cancelAnimationFrame=()=>{}
  const view=new View(160)
  const frame={session:'native',cycle:240,bpm:128,beatsPerCycle:4,sampledAt:Date.now()}
  const tracks=[{id:1,start:240,cycles:[[ ['bd',0] ],[]]},{id:2,start:240,cycles:[[]]}]
  view.receive({transport:frame,tracks,tracksSequence:1,tracksSampledAt:frame.sampledAt})
  view.clock=()=>240
  view.show(true)
  view.changeZoom(.5)
  view.paint()
  view.pan(-1)
  view.paint()
  const block=view.rows[1].blocks[0]
  block.el.focus()
  view.body.onkeydown({target:block.el,key:'Home',preventDefault(){},stopPropagation(){}})
  assert.equal(view.start,160)
  assert.equal(view.span,160)
  assert.equal(view.follow,true)
  assert.equal(view.pin,null)
  assert.equal(global.document.activeElement,view.rows[1].blocks.find(b=>b.at===240).el)
  const sample=view.rows[0].blocks.find(b=>b.at===240)
  sample.el.getBoundingClientRect=()=>({left:0,width:20})
  view.body.onpointermove({target:sample.el,clientX:1})
  assert.match(view.detail.textContent,/bd/)
  view.body.onpointermove({target:view.body,clientX:1})
  assert.match(view.detail.textContent,/d2/)
  global.document.activeElement=null
  view.body.onpointermove({target:sample.el,clientX:1})
  view.body.onpointermove({target:view.body,clientX:1})
  assert.equal(view.detail.textContent,'')
})
