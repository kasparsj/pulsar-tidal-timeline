const test = require('node:test')
const assert = require('node:assert/strict')
const {sizes,resizeState,panelBudget} = require('../lib/resize')

test('fit tracks uses measured rows and available editor space',()=>{
  const fit = resizeState()
  assert.deepEqual(sizes(900,130,42,420,fit), {minimum:42,maximum:420,height:420})
  assert.deepEqual(sizes(480,130,42,420,fit), {minimum:42,maximum:230,height:230})
  assert.equal(sizes(900,130,42,672,fit).height,650)
  assert.equal(sizes(900,130,42,0,fit).height,0)
  assert.equal(sizes(900,130,42,210,fit).height,210)
})
test('restored manual height survives a temporary viewport or row-count clamp',()=>{
  const manual = resizeState({mode:'manual',height:336})
  assert.equal(sizes(480,130,42,420,manual).height,230)
  assert.equal(sizes(900,130,42,84,manual).height,84)
  assert.equal(sizes(900,130,42,672,manual).height,336)
  assert.deepEqual(manual,{mode:'manual',height:336})
})
test('tiny workspaces and invalid persisted sizes remain bounded',()=>{
  assert.equal(sizes(280,130,42,420,resizeState()).height,42)
  assert.equal(sizes(220,130,42,420,resizeState()).height,42)
  assert.deepEqual(resizeState({mode:'manual',height:NaN}),{mode:'manual',height:168})
  assert.deepEqual(resizeState({mode:'other',height:-100}),{mode:'fit',height:168})
})


test('sibling panels reduce editor budget independently of Timeline rendered height',()=>{
  let timelineHeight = 250
  let clockHeight = 110
  const root = {getBoundingClientRect:()=>({height:timelineHeight})}
  const sibling = height => ({getBoundingClientRect:()=>({height:height()}),contains:()=>false})
  const bottom = {
    getBoundingClientRect:()=>({height:timelineHeight+70}),
    contains:element=>element===root
  }
  const workspace = {clientHeight:900}
  const panels = [sibling(()=>30),sibling(()=>clockHeight),bottom,sibling(()=>20)]
  const budget = ()=>panelBudget(workspace,root,panels)
  const manual = resizeState({mode:'manual',height:336})
  assert.equal(budget(),670)
  timelineHeight = 500
  assert.equal(budget(),670)
  assert.equal(sizes(budget(),130,42,672,manual).height,336)
  clockHeight = 490
  assert.equal(budget(),290)
  assert.equal(sizes(budget(),130,42,672,manual).height,42)
  clockHeight = 110
  assert.equal(sizes(budget(),130,42,672,manual).height,336)
  assert.equal(panelBudget(workspace,root,[]),900)
  workspace.clientHeight = 80
  assert.equal(budget(),0)
})
