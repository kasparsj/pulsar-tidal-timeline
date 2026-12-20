'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const {layout,current,rhythm} = require('../../lib/geometry')
const windowAt = require('../../lib/windows')
const View = require('../../lib/view')
const ClockLink = require('../../lib/clock-link')
const clock = require(process.env.HOME+'/Work2/pulsar-tidal-clock/lib/position')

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
  assert.equal(view.rows[0].blocks[1].label,'—')
  assert.equal(view.rows[0].blocks[2].label,'?')
  assert.match(view.freshness.textContent,/Sampled controls/)
  assert.equal(view.rows[0].blocks[0].el.children.length,2)
  assert.deepEqual(view.rows[0].blocks[0].el.children.map(e=>e.style.left),['0%','50%'])
  assert.equal(view.rows[0].blocks[3].el.children[0].className,'tt-held')
  assert.deepEqual(view.rows[0].blocks[4].el.children.map(e=>e.style.top),['0%','50%'])
  assert.deepEqual(view.rows[0].blocks[4].el.children.map(e=>e.style.left),['0%','25%'])
  const first=view.rows[0].blocks[0].el
  first.focus()
  view.body.onkeydown({target:first,key:'ArrowRight',preventDefault(){},stopPropagation(){}})
  assert.equal(global.document.activeElement,view.rows[0].blocks[1].el)
  assert.equal(view.rows[0].blocks[1].el.tabIndex,0)
  settings['pulsar-tidal-clock.cyclesPerSection']=32
  link.refresh()
  assert.match(view.window.textContent,/Window 3\/5/)
  view.link({...frame,span:640},{mode:'passes',width:32})
  assert.equal(view.linkHint,'640 cycles')
  settings['pulsar-tidal-clock.endBehavior']='overtime'
  link.refresh()
  assert.equal(view.window.textContent,'Clock windows unavailable')
  feed.snapshot={transport:feed.snapshot.transport,tracks:[],tracksSequence:null}
  link.receive(feed.snapshot)
  assert.equal(view.rows.length,0)
  assert.match(view.hint.textContent,/expired/)
  assert.equal(view.freshness.textContent,'')
})
