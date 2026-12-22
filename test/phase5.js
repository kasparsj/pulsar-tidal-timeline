'use strict'
const assert = require('assert').strict
const fs = require('fs')
const path = require('path')
const {execFile} = require('child_process')
const {dispatch, delay} = require('./panel')
const silentClock = require('./silent-clock')
const phase7 = process.env.P7_SHORT === '1'
const SCHEDULE = phase7
  ? {cold:1000,warm:7000,pan:9000,kick:15000,burst:21000,shared:31000,invalid:37000,recovery:40000}
  : {cold:5000,warm:25000,pan:50000,burst:100000,shared:150000,invalid:210000,recovery:235000}
const duration = phase7 ? 47000 : 300000
function append(file,row) {
  fs.appendFileSync(path.join(process.env.P5_OUT,file),JSON.stringify({epochMs:Date.now(),monoMs:performance.now(),...row})+'\n')
}
function sampleResources(browserPid) {
  execFile('/bin/ps',['-axo','pid=,ppid=,%cpu=,rss='],(error,stdout) => {
    if(error)return append('resources.jsonl',{error:error.message})
    const processes=stdout.trim().split('\n').map(line=>{
      const [pid,ppid,cpu,rssKiB]=line.trim().split(/\s+/).map(Number)
      return {pid,ppid,cpu,rssKiB}
    })
    const selected=new Set([browserPid,process.pid])
    for(let size=0;size!==selected.size;){
      size=selected.size
      for(const p of processes)if(selected.has(p.ppid))selected.add(p.pid)
    }
    append('resources.jsonl',{processes:processes.filter(p=>selected.has(p.pid))})
  })
}
async function until(check,label,timeout=35000) {
  const end=performance.now()+timeout
  while(!check()){
    assert.ok(performance.now()<end,'Timed out waiting for '+label)
    await delay(20)
  }
}
async function paint() {
  let painted=false
  requestAnimationFrame(()=>requestAnimationFrame(()=>{painted=true}))
  await until(()=>painted,'paint opportunity',4000)
}
module.exports=async function phase5(root,main,editor) {
  const mode=process.env.P5_MODE
  assert.ok(mode==='baseline'||mode==='active')
  assert.equal(!!main,mode==='active')
  assert.equal(editor.getGrammar().scopeName,'source.tidalcycles')
  const original=editor.getText()
  const state=()=>main?.getArrangement()
  const basePan='  d2 pulseShake'
  const firstPan='  d2 $ pulseShake # pan "0.4 0.6"'
  const secondPan='  d2 $ pulseShake # pan "0.2 0.8"'
  const originalKick=original.slice(original.indexOf('  d1 $'),original.indexOf('    -- # shape'))
  const kick2='  d1 $ s "bd*2"\n'
  const kick3='  d1 $ s "bd*3"\n',kick4='  d1 $ s "bd*4"\n'
  const badKick='  d1 notDefinedPhaseFive\n',recoveredKick='  d1 $ s "bd"\n'
  const shared=original.slice(original.indexOf('let pulseShake'),original.indexOf('\n\nresetCycles'))
  const changedShared=shared.replace('hpf 3800','hpf 3900')
  assert.notEqual(changedShared,shared)
  const replace=(before,after)=>{
    assert.ok(editor.getText().includes(before),'Missing edit '+before)
    editor.setText(editor.getText().replace(before,after))
  }
  const select=text=>{
    const start=editor.getText().indexOf(text)
    assert.ok(start>=0,'Missing selection '+text)
    const buf=editor.getBuffer()
    editor.setSelectedBufferRange([buf.positionForCharacterIndex(start),buf.positionForCharacterIndex(start+text.length)])
  }
  const remote=require(path.join(process.resourcesPath,'app.asar/node_modules/@electron/remote'))
  const win=remote.getCurrentWindow()
  const browserPid=remote.getGlobal('process').pid
  win.setContentSize(1160,780)
  win.showInactive()
  append('events.jsonl',{kind:'host',mode,pulsar:atom.getVersion(),browserPid,rendererPid:process.pid})
  const reference=JSON.parse(fs.readFileSync(path.join(root,'reference.json')))
  await silentClock(root,main,async exercise=>{
    let lastWorker=null
    function worker(){
      const active=main?.preload?.worker
      const pid=active?.snapshot?active.child?.pid||null:null
      if(pid===lastWorker)return
      if(lastWorker)append('events.jsonl',{kind:'worker',pid:lastWorker,active:false})
      if(pid)append('events.jsonl',{kind:'worker',pid,active:true})
      lastWorker=pid
    }
    const workers=setInterval(worker,20)
    const resources=setInterval(()=>sampleResources(browserPid),1000)
    const started=performance.now()
    const launch=main?.preload.launch
    if(phase7 && main){
      main.preload.launch=function(...args){
        const child=launch.apply(this,args)
        let requestStarted, framed=false
        function complete(extra){
          if(requestStarted===undefined)return
          append('events.jsonl',{kind:'renderer-process',pid:child.pid,
            elapsedMs:performance.now()-requestStarted,startMonoMs:requestStarted,...extra})
          requestStarted=undefined
        }
        const write=child.stdin.write
        child.stdin.write=function(...input){
          if(typeof input[0]==='string' && input[0].endsWith('\n')){
            framed=true
            requestStarted=performance.now()
          }
          return write.apply(this,input)
        }
        const send=child.stdin.end
        child.stdin.end=function(...input){
          if(input[0]!==undefined && !framed)requestStarted=performance.now()
          return send.apply(this,input)
        }
        child.stdout.on('data',bytes=>{
          if(framed && bytes.includes(10))complete({framed:true})
        })
        child.once('close',(code,signal)=>complete({code,signal}))
        return child
      }
    }
    const event=(kind,edit,extra={})=>append('events.jsonl',{kind,edit,offsetMs:performance.now()-started,cycle:exercise.cycle(),...extra})
    async function at(edit){
      const offset=SCHEDULE[edit]
      while(performance.now()-started<offset)await delay(Math.min(30,offset-(performance.now()-started)))
      assert.ok(performance.now()-started-offset<1000,'Schedule slipped for '+edit)
    }
    function evaluate(edit,text,command='eval'){
      select(text)
      exercise.takeWrites()
      const start=performance.now()
      event('dispatch',edit,{command,expression:text})
      assert.ok(atom.commands.dispatch(atom.views.getView(editor),'tidalcycles:'+command))
      assert.deepEqual(exercise.takeWrites(),[':{',...text.split('\n'),':}'])
      worker()
      return start
    }
    async function visible(edit,start,predicate,reused=false){
      if(!main)return
      await until(()=>!state().refreshing && predicate(state()),edit)
      assert.ok(main.arrangement.panel.isVisible())
      assert.ok(main.arrangement.element.querySelector('.ta-canvas').getBoundingClientRect().width>0)
      assert.match(main.arrangement.element.textContent,/playback unverified/i)
      const ready=performance.now()
      await paint()
      if(phase7){
        assert.equal(main.arrangement.result,state().result)
        assert.equal(main.arrangement.error,state().error)
        assert.ok(main.arrangement.hits.length)
        for(const lane of main.arrangement.tracks){
          assert.equal(lane.events.length,state().result.tracks[lane.lane].length)
        }
      }
      worker()
      event('visible',edit,{elapsedMs:performance.now()-start,readyMs:ready-start,reused,status:state().status,error:state().error||null,
        tracks:Object.fromEntries(Object.entries(state().result.tracks).map(([k,v])=>[k,v.length]))})
    }
    const values=(s,lane,param)=>[...new Set(s.result?.tracks[lane]?.map(e=>e.controls[param]?.[1])||[])].sort()
    try {
      event('start','rehearsal',{childPid:exercise.childPid})
      sampleResources(browserPid)
      for(const edit of ['cold','warm']){
        await at(edit)
        if(!main){event('control',edit);continue}
        const start=performance.now()
        event('dispatch',edit,{command:'preload-arrangement'})
        assert.ok(dispatch('preload-arrangement'))
        worker()
        await visible(edit,start,s=>s.status==='loaded' && s.reused===(edit==='warm'),edit==='warm')
        assert.deepEqual(state().result,reference)
      }
      await at('pan')
      replace(basePan,firstPan)
      let start=evaluate('pan',firstPan)
      await visible('pan',start,s=>!s.error && values(s,'d2','pan').join(',')==='0.4,0.6')
      await exercise.verifySend('P5_PAN_RETURNED')
      if(phase7){
        await at('kick')
        replace(originalKick,kick2)
        start=evaluate('kick',kick2.trimEnd())
        await visible('kick',start,s=>!s.error && s.result?.tracks.d1.length===320)
        await exercise.verifySend('P7_KICK_RETURNED')
      }
      await at('burst')
      replace(firstPan,secondPan)
      replace(phase7?kick2:originalKick,kick3)
      const group=editor.getText().slice(editor.getText().indexOf('\ndo\n')+1,editor.getText().indexOf(kick3)+kick3.trimEnd().length)
      const groupStart=evaluate('burst-group',group,'eval-multi-line')
      replace(kick3,kick4)
      start=evaluate('burst-final',kick4.trimEnd())
      await visible('burst-final',start,s=>!s.error && values(s,'d2','pan').join(',')==='0.2,0.8' && s.result?.tracks.d1.length===640)
      if(main)event('coalesced','burst-group',{elapsedMs:performance.now()-groupStart,finalEdit:'burst-final'})
      await exercise.verifySend('P5_BURST_RETURNED')
      await at('shared')
      replace(shared,changedShared)
      start=evaluate('shared',changedShared,'eval-multi-line')
      await visible('shared',start,s=>!s.error && values(s,'d2','hcutoff').join(',')==='3900')
      await exercise.verifySend('P5_SHARED_RETURNED')
      await at('invalid')
      const previous=state()?.result
      replace(kick4,badKick)
      start=evaluate('invalid',badKick.trimEnd())
      await visible('invalid',start,s=>!!s.error && s.result===previous)
      await exercise.errorSeen('notDefinedPhaseFive')
      await at('recovery')
      replace(badKick,recoveredKick)
      start=evaluate('recovery',recoveredKick.trimEnd())
      await visible('recovery',start,s=>!s.error && s.result?.tracks.d1.length===160)
      await exercise.verifySend('P5_RECOVERY_RETURNED')
      await until(()=>performance.now()-started>=duration && exercise.cycle()>=duration/1875,'full-duration rehearsal',95000)
      event('end','rehearsal')
      assert.doesNotMatch(exercise.errors(),/Failed to Stream\.doTick|exception/i)
    }finally{
      clearInterval(workers)
      clearInterval(resources)
      if(phase7 && main)main.preload.launch=launch
    }
  },true)
  if(main)await atom.packages.deactivatePackage('tidal-timeline')
  fs.writeFileSync(path.join(root,'passed.json'),JSON.stringify({mode,pulsar:atom.getVersion(),schedule:SCHEDULE,duration})+'\n')
}
