'use strict'
const assert = require('assert').strict
const {spec} = require('./panel')
const Panel = require('../lib/arrangement-panel')

spec('Arrangement panel supports unequal phrases, local transport and keyboard inspection',async workspace=>{
  const view={element:document.createElement('section'),show(){}}
  const source={file:'written.txt',line:1,hash:'a'.repeat(64)}
  const score={version:1,title:'Study',length:19,lanes:[
    {id:'d1',label:'Line A',spans:[
      {start:0,end:7,band:'A',phrase:'Opening',kind:'pattern',id:'one',label:'Motif',source},
      {start:7,end:12,band:'B',phrase:'Bridge',kind:'pattern',id:'two',label:'Variation',source},
      {start:12,end:19,band:'C',phrase:'Closing',kind:'pattern',id:'one',label:'Motif'}
    ]},
    {id:'d2',label:'Line B',spans:[
      {start:0,end:7,band:'A',phrase:'Opening',kind:'rest'},
      {start:7,end:12,band:'B',phrase:'Bridge',kind:'unknown'},
      {start:12,end:19,band:'C',phrase:'Closing',kind:'section'}
    ]}
  ],cues:[{at:12,label:'Change'}]}
  const frame=['session',Date.now(),6.2,[20,35],false,[
    [1,[],[.25],[.5],[1,1,false],'score'],
    [2,[],[],[],[1,1,false],'score']
  ],[['Opening',0,0],['Bridge',20,35]],'1:1',[],['Study',19,true,['Line A','Line B'],['X','Y']],1,[7,5]]
  const panel=new Panel(view,()=>null,()=>({sourceLine:()=> 'authored expression'}),{},workspace)
  workspace.appendChild(panel.element)
  const sent=[]
  panel.reader.send=values=>sent.push(values)
  try {
    panel.receive(frame,score,{local:8.2,min:7,max:11})
    const a=panel.arrangement
    assert.equal(a.cycle,8.2)
    assert(a.title.textContent.includes('Loop 7–12'))
    a.sizeInput.value='88'
    a.sizeInput.oninput()
    assert.equal(panel.serialize().height,88)
    a.select('d1',0,true)
    assert.equal(a.element.querySelectorAll('.ar-occurrence').length,1)
    assert.equal(a.element.querySelectorAll('.ar-span').length,6)
    a.select('d1',0,true)
    assert(a.seekButton.disabled)
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}))
    assert.equal(a.selection.cycle,8)
    assert.equal(document.activeElement.dataset.start,'7')
    a.seekButton.click()
    assert.deepEqual(sent,[[8]])
    a.sourceButton.click()
    assert(panel.source.textContent.includes('authored expression'))
    a.select('d1',12,true)
    assert(panel.source.hidden)
    a.cueMarkers[0].click()
    assert.equal(a.selection.cycle,12)
    assert(a.seekButton.disabled)
    assert.equal(panel.reader.detailRows[0].hits.querySelectorAll('.written').length,1)
    assert.equal(panel.reader.detailRows[0].hits.querySelectorAll('.played').length,1)
    assert.equal(panel.anchorSelect.value,'')
    assert(!panel.dot.hidden)
    panel.anchorSelect.value='1'
    panel.anchorSelect.onchange()
    assert.deepEqual(sent.at(-1),[20,35])
    frame[4]=true
    panel.receive(frame,score,{local:8.2,min:7,max:11})
    assert.equal(panel.anchorSelect.value,'1')
    frame[3]=[21,35]
    panel.receive(frame,score,{local:8.2,min:7,max:11})
    assert.equal(panel.anchorSelect.value,'')
    frame[3]=[20,35]
    frame[4]=false
    panel.receive(frame,score,{local:8.2,min:7,max:11})
    assert.equal(panel.anchorSelect.value,'')
    panel.anchorSelect.value='1'
    panel.anchorSelect.onchange()
    assert.deepEqual(sent.slice(-2),[[20,35],[20,35]])
    frame[5][0][4]=[-1,-1,true]
    frame[5][1][4]=[-1,-1,false]
    panel.receive(frame,score,{local:19,min:0,max:19})
    assert.equal(panel.reader.detailRows[0].position.textContent,'Stopped')
    assert(!panel.reader.detailRows[0].position.classList.contains('protected'))
    assert(panel.dot.hidden)
    assert.equal(panel.anchorSelect.value,'')
    panel.receive(null)
    assert(a.element.hidden && panel.details.hidden && panel.source.hidden)
    assert.equal(panel.element.lastChild,view.element)
  } finally {
    panel.dispose()
    panel.element.remove()
  }
})
