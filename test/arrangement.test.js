'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {eventsFor,sourceRow,density,stackEvents,detailStack,makeTracks}=require('../lib/arrangement')
const arc=(a,b)=>[[a,2],[b,2]]
const event=(part,whole=part)=>({part,whole,controls:{s:['VS','kick']}})

test('density retains every simultaneous fragment and separate held and unknown counts',()=>{
  const events=eventsFor([
    event(arc(0,2)),event(arc(0,2)),event(arc(0,2),arc(-1,2)),event(arc(1,2),null)
  ],0)
  assert.deepEqual(density(events,0,1,.5),[
    {from:0,counts:[2,1,0]},{from:.5,counts:[2,1,1]}
  ])
  const {placed,count}=stackEvents(events,0,1)
  assert.equal(count,4)
  assert.deepEqual(placed.map(e=>e.slot),[0,1,2,3])
  assert.equal(stackEvents(events,0,1,2).count,3)
})

test('visible subpixel fragments use density even at a detail zoom',()=>{
  const events=eventsFor(Array.from({length:64},(_,i)=>event([[i,64],[i+1,64]])),0)
  assert.equal(detailStack(events,0,1,8,12),null)
  assert.equal(density(events,0,1,.25).reduce((sum,bin)=>sum+bin.counts[0],0),64)
  assert.equal(detailStack(events,0,1,8,128).placed.length,64)
  const later=eventsFor([event(arc(0,2)),event([[129,64],[130,64]])],0)
  assert.equal(detailStack(later,0,1,8,12).placed.length,1)
})

test('coincident onsets preserve renderer order despite different durations',()=>{
  const long=event(arc(0,4)),short=event(arc(0,2))
  const events=eventsFor([long,short],0)
  assert.deepEqual(stackEvents(events,0,2).placed.map(e=>e.event),[long,short])
})

test('absolute large rational coordinates are reduced relative to the selected span',()=>{
  const events=eventsFor([event([[4000000001,4],[4000000002,4]],[[1000000000,1],[4000000002,4]])],1e9)
  assert.equal(events[0].from,.25)
  assert.equal(events[0].to,.5)
  assert.equal(events[0].kind,'held')
})

test('source mapping distinguishes assignment starts, comments and continuations',()=>{
  const text='let x = note "d1"\n    d1 y\n-- d2 y\ndo\n  d2 x\n    # s "d2"\n  d1 z\n  d10 z'
  assert.equal(sourceRow(text,'d1'),6)
  assert.equal(sourceRow(text,'d2'),4)
  assert.equal(sourceRow(text,'d10'),7)
  assert.equal(sourceRow(text,'d3'),null)
  assert.equal(sourceRow('d1 x\nd1 y','d1'),null)
  assert.equal(sourceRow('d1 x\u2028d2 y','d1'),null)
  assert.equal(sourceRow('d1 -- kick\n  $ s "bd*64"','d1'),0)
  assert.equal(sourceRow('do\n  d1 silence\n  \u00a0d2 silence','d2'),2)
})
test('numeric lane ordering and sample names preserve explicit rests',()=>{
  const tracks=makeTracks({start:0,tracks:{d10:[],d2:[event(arc(0,2))],d4:[]}})
  assert.deepEqual(tracks.map(t=>[t.lane,t.samples,t.events.length]),[['d2',['kick'],1],['d4',[],0],['d10',[],0]])
})

test('manual cue captions identify cycle, action, lane and one-shot sample',()=>{
  const {cueLabel}=require('../lib/arrangement')
  assert.equal(cueLabel({cycle:468,action:'replace',lane:'d8'}),'468 · Replace · d8')
  assert.equal(cueLabel({cycle:512,action:'stop',lane:'d8'}),'512 · Stop · d8')
  assert.equal(cueLabel({cycle:488,action:'once',events:[event(arc(0,2))]}),'488 · Once · kick')
})

test('onsets distinguish equal fragment counts after a subdivision edit',()=>{
  const count=whole=>makeTracks({start:0,tracks:{d2:[event(arc(0,1)),event(arc(1,2),whole)]}})[0]
  assert.equal(count(arc(0,2)).onsets,1)
  assert.equal(count(arc(1,2)).onsets,2)
})
