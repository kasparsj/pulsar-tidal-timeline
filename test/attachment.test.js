'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawn} = require('node:child_process')
const {once,EventEmitter} = require('node:events')
const launchOps = require('../lib/launch')
const {attach,selection,current,checkEnvironment} = launchOps
const Association = require('../lib/association')
const {setTimeout:delay} = require('node:timers/promises')

const valid = `-package-id tdl-1.10.1-77a62669
-package-id tdl-cr-1.10.1-51f917de
base language is: GHC2021
with the following modifiers:
  -XOverloadedStrings
base language is: GHC2021
with the following modifiers:
  -XExtendedDefaultRules
  -XNoMonomorphismRestriction
  -XOverloadedStrings
import Prelude -- implicit
`
test('attachment gates package and language identities',()=>{
  checkEnvironment(valid)
  const newer=valid.replace('1.10.1-77a62669','1.10.3-8cd927fe')
  assert.throws(()=>checkEnvironment(newer))
  checkEnvironment(newer.replace('1.10.1-51f917de','1.10.2-ae81ecd8'))
  checkEnvironment(valid.replace('import Prelude -- implicit','tidal> import Prelude'))
  for(const bad of [
    valid.replace('77a62669','other'),
    valid+'-package-id tdl-1.9.5-other\n',
    valid.replace('-XOverloadedStrings','-XGADTs'),
    valid.replace('GHC2021','Haskell2010'),
    valid.replace('import Prelude -- implicit','import Prelude hiding (id)'),
    valid.replace('import Prelude -- implicit','tidal> import Prelude hiding (id)'),
    valid+'tidal> import Prelude hiding (id)\n'
  ]) assert.throws(()=>checkEnvironment(bad))
})

async function fixture(t,body) {
  const parent=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'timeline-attachment-')))
  const child=spawn('ghci',['-ignore-dot-ghci'],{cwd:parent})
  const done=once(child,'exit')
  const roots=()=>fs.readdirSync(os.tmpdir()).filter(n=>n.startsWith('timeline-attach-'))
  const before=new Set(roots())
  const added=()=>roots().filter(n=>!before.has(n)).map(n=>path.join(os.tmpdir(),n))
  const ghci=new EventEmitter()
  ghci.process=child
  ghci.writeLine=line=>child.stdin.write(line+'\n')
  let stdout='',stderr=''
  child.stdout.on('data',data=>{stdout+=data;ghci.emit('stdout',data.toString())})
  child.stderr.on('data',data=>{stderr+=data;ghci.emit('stderr',data.toString())})
  global.atom={getConfigDirPath:()=>parent,config:{get:()=> 'default'},
    packages:{getActivePackage:name=>name==='tidalcycles'&&({metadata:{version:'4.3.0'},mainModule:{repl:{ghci}}})}}
  const run=async(lines,marker='MARK'+Math.random().toString(36).slice(2))=>{
    ghci.writeLine([...lines,`checkDone <- putStrLn "${marker}"`].join('\n'))
    for(let i=0;i<200;i++){
      if(stdout.includes(marker)) return stdout
      await delay(50)
    }
    throw Error('GHCi marker timeout: '+stdout+'\n'+stderr)
  }
  try{
    await run([':set -package tidal-core',':set -XOverloadedStrings','import Sound.Tidal.Context'])
    await body({run,ghci,child,parent,added,logs:()=>stdout+'\n'+stderr})
  } finally{
    delete global.atom
    if(child.exitCode===null && child.signalCode===null) child.kill()
    await done
    assert.deepEqual(added(),[])
    fs.rmSync(parent,{recursive:true,force:true})
  }
}
test('real GHCi attaches once, pins the selection, and honors stop',async t=>{
  await fixture(t,async({run,logs})=>{
    await run(['tidal <- startStream (defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False}) []',
      'let it = 789 :: Int'])
    let launch
    try {launch=await attach(current())} catch(error){throw Error(error.message+'\n'+logs())}
    const session=await selection(launch)
    assert.match(session,/^p-\d+-[a-f0-9]{32}$/)
    assert(!fs.existsSync(path.join(launch.root,'attach.ghci')))
    assert(!fs.existsSync(path.join(launch.root,'pending')))
    assert.match(fs.readFileSync(path.join(launch.root,'accepted'),'utf8'),/^[a-f0-9]{32}$/)
    await assert.rejects(()=>selection({...launch,ino:launch.ino+1}),/Launch replaced/)
    const announcement=path.join(launch.root,'selection')
    fs.chmodSync(announcement,0o644)
    await assert.rejects(()=>selection(launch),/Unsafe handshake/)
    fs.chmodSync(announcement,0o600)
    const out=await run(['proof <- tidalStreamWitnessV1 tidal','showProof <- putStrLn proof','showIt <- print it','t1 $ s "bd*2"'])
    assert(out.includes(session))
    assert(out.includes('789'))
    const wrong=await run(['import qualified Control.Concurrent.MVar as TestMap',
      'mapBefore <- TestMap.readMVar (sPMapMV tidal)',
      'differentMap <- TestMap.newMVar mapBefore',
      'rejectedWitness <- tidalStreamWitnessV1 (tidal {sPMapMV=differentMap})',
      'wrongStreamPrinted <- putStrLn ("WRONG_STREAM " ++ rejectedWitness)'])
    assert.match(wrong,/WRONG_STREAM -/)

    await assert.rejects(attach(current()),/already attempted/)
    await run(['stopped <- timelineStop'])
    await assert.rejects(()=>selection(launch),{code:'ENOENT'})
    // A competing announcement cannot be replaced by a failed restart.
    fs.writeFileSync(announcement,'other owner',{mode:0o600,flag:'wx'})
    await run(['failedRestart <- timelineRestart','afterFailed <- tidalStreamWitnessV1 tidal','failedProof <- putStrLn ("FAILED_RESTART " ++ afterFailed)'])
    assert.match(logs(),/FAILED_RESTART -/)
    assert.equal(fs.readFileSync(announcement,'utf8'),'other owner')
    await assert.rejects(()=>selection(launch),/Wrong launch/)
    fs.unlinkSync(announcement)
    await run(['restarted <- timelineRestart'])
    assert.notEqual(await selection(launch),session)
    assert(!fs.existsSync(path.join(launch.root,session)), 'Retired publisher directory must be withdrawn')
  })
})
test('late unrelated GHCi stderr cannot invalidate positive attachment proof',async t=>{
  await fixture(t,async({run,ghci,logs})=>{
    await run(['tidal <- startStream (defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False}) []',
      'import qualified Control.Concurrent as TestDelay'])
    ghci.writeLine('lateWait <- TestDelay.threadDelay 500000\nlet lateBroken = definitelyMissingName')
    const launch=await attach(current())
    assert(launch.stderrObserved)
    assert.match(logs(),/definitelyMissingName/)
    assert.match(await selection(launch),/^p-\d+-[a-f0-9]{32}$/)
  })
})
test('real GHCi refuses colliding bindings and missing stream',async t=>{
  await fixture(t,async({run,added,logs})=>{
    await run(['let t1 = 123 :: Int','let it = 456 :: Int'])
    await assert.rejects(attach(current()),/binding collision/)
    assert.equal(added().length,1)
    assert(added().every(n=>!fs.existsSync(path.join(n,'selection'))))
    const out=await run(['preserved <- print (t1,it)'])
    assert.match(out,/\(123,456\)/,logs())
  })
  await fixture(t,async({added})=>{
    await assert.rejects(attach(current()),/binding collision or unavailable stream/)
    assert.equal(added().length,1)
    assert(added().every(n=>!fs.existsSync(path.join(n,'selection'))))
  })
})

for(const phase of ['before preflight','during preflight']) test('ownership conflict '+phase+' prevents any publisher or retry',async t=>{
  await fixture(t,async({run,ghci,added,logs})=>{
    await run(['tidal <- startStream (defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False}) []'])
    let attempts=0,writes=0,pending,conflicted=false,output=''
    const originalWrite=ghci.writeLine.bind(ghci)
    ghci.writeLine=line=>{
      if(line.includes('TIMELINE_BEGIN_')) writes++
      return originalWrite(line)
    }
    const service={feed:null,clear(){this.feed=null},select(){assert.fail('Conflicted session was selected')}}
    const history=[]
    const ops={...launchOps,attach(target,assertReserved,signal){
      attempts++
      pending=attach(target,assertReserved,signal)
      return pending
    }}
    let association=new Association(service,state=>history.push(state),ops)
    const observe=value=>{
      output+=value
      if(phase==='during preflight' && !conflicted && /TIMELINE_BEGIN_[a-f0-9]{32}/.test(output)) {
        conflicted=true
        association.conflict()
      }
    }
    ghci.on('stdout',observe)
    try{
      association.configure(true)
      if(phase==='before preflight') {
        conflicted=true
        association.conflict()
      }
      await assert.rejects(pending,/ownership conflict/)
      assert(conflicted)
      assert.equal(writes,phase==='before preflight'?0:1)
      assert.equal(attempts,1)
      assert.deepEqual(added(),[])
      assert.equal(service.feed,null)
      assert.equal(history.at(-1),'Conflict')
      const publicNames=[...Array.from({length:16},(_,i)=>'t'+(i+1)),
        'timelineStop','timelineRestart','tidalStreamWitnessV1']
      await run(publicNames.map(name=>':t '+name))
      for(const name of publicNames)
        assert.match(logs(),new RegExp('Variable not in scope: '+name+'(?:\\s|$)'))

      association.dispose()
      association=new Association(service,state=>history.push(state),ops)
      association.configure(true)
      await delay(600)
      assert.equal(attempts,1)
      assert.equal(writes,phase==='before preflight'?0:1)
      assert.equal(history.at(-1),'Conflict')
      assert.equal(service.feed,null)
      assert.deepEqual(added(),[])
    }finally{
      ghci.removeListener('stdout',observe)
      association.dispose()
    }
  })
})

for(const phase of ['queued before execution','after provisional witness']) test('ownership conflict '+phase+' cancels queued attachment',async t=>{
  await fixture(t,async({run,ghci,added,logs})=>{
    await run(['tidal <- startStream (defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False}) []',
      'import qualified Control.Concurrent as TestDelay'])
    let attempts=0,writes=0,promise,conflicted=false,output='',root
    const service={feed:null,clear(){this.feed=null},select(){assert.fail('Conflicted session was selected')}}
    const history=[]
    const ops={...launchOps,attach(target,assertReserved,signal){
      attempts++
      promise=attach(target,assertReserved,signal)
      return promise
    }}
    let association=new Association(service,state=>history.push(state),ops)
    const cancel=()=>{
      assert(!conflicted)
      conflicted=true
      assert.equal(added().length,1)
      root=added()[0]
      assert(fs.existsSync(path.join(root,'pending')))
      assert(!fs.existsSync(path.join(root,'accepted')))
      association.conflict()
      assert(!fs.existsSync(path.join(root,'pending')),'Cancellation must revoke pending synchronously')
    }
    const originalWrite=ghci.writeLine.bind(ghci)
    ghci.writeLine=line=>{
      if(line.includes('TIMELINE_BEGIN_')) {
        writes++
        if(writes===2 && phase==='queued before execution') {
          // Queue a delay before the real second batch. The cancellation
          // takes effect after dispatch, before GHCi loads the guarded script.
          originalWrite('queuedWait <- TestDelay.threadDelay 500000')
          const result=originalWrite(line)
          cancel()
          return result
        }
      }
      return originalWrite(line)
    }
    const observe=value=>{
      output+=value
      if(phase==='after provisional witness' && !conflicted &&
          /TIMELINE_WITNESS_[a-f0-9]{32} p-\d+-[a-f0-9]{32}/.test(output)) {
        const [launchRoot]=added()
        assert(fs.existsSync(path.join(launchRoot,'selection')))
        cancel()
      }
    }
    ghci.on('stdout',observe)
    try{
      association.configure(true)
      await assert.rejects(promise,/ownership conflict/)
      assert(conflicted)
      assert.equal(writes,2)
      assert.equal(attempts,1)
      await run([])
      for(let i=0;i<100 && fs.existsSync(path.join(root,'selection'));i++) await delay(50)
      assert(!fs.existsSync(path.join(root,'selection')))
      assert(!fs.existsSync(path.join(root,'accepted')))
      assert(!fs.readdirSync(root).some(name=>/^p-\d+-/.test(name)), 'Canceled publisher files must be withdrawn')
      if (phase==='queued before execution') {
        const publicNames=[...Array.from({length:16},(_,i)=>'t'+(i+1)),
          'timelineStop','timelineRestart','tidalStreamWitnessV1']
        await run(publicNames.map(name=>':t '+name))
        for(const name of publicNames)
          assert.match(logs(),new RegExp('Variable not in scope: '+name+'(?:\\s|$)'))
      } else {
        await run(['cancelWitness <- tidalStreamWitnessV1 tidal','cancelProof <- putStrLn ("CANCELED_WITNESS " ++ cancelWitness)',
          'cancelRestart <- timelineRestart','afterCancel <- tidalStreamWitnessV1 tidal','afterProof <- putStrLn ("CANCELED_RESTART " ++ afterCancel)'])
        assert.match(logs(),/CANCELED_WITNESS -/)
        assert.match(logs(),/CANCELED_RESTART -/)
      }
      association.dispose()
      association=new Association(service,state=>history.push(state),ops)
      association.configure(true)
      await delay(600)
      assert.equal(attempts,1)
      assert.equal(writes,2)
      assert.equal(history.at(-1),'Conflict')
      assert.equal(service.feed,null)
      assert(!fs.existsSync(path.join(root,'selection')))
      assert(!fs.readdirSync(root).some(name=>/^p-\d+-/.test(name)))
    }finally{
      ghci.removeListener('stdout',observe)
      association.dispose()
    }
  })
})

// Replace only the wall clock in the temporary script. No audio, Link,
// listeners or real clock are started by these session-binding tests.
async function inertSession({run,ghci,added}) {
  const write=ghci.writeLine
  ghci.writeLine=line=>{
    if (line.includes(':script ')) {
      const file=path.join(added()[0],'attach.ghci')
      const script=fs.readFileSync(file,'utf8')
        .replace(/Timeline\w+Tidal\.streamGetNow (?:\(timeline\w+Stream (?:tl|timeline)\)|st)/g,'(return (144 :: Time))')
        .replace(/Timeline\w+Tidal\.streamGetCPS st/g,'(return (1 :: Time))')
      assert.doesNotMatch(script,/streamGetNow|streamGetCPS|startStream/)
      fs.writeFileSync(file,script)
    }
    write(line)
  }
  await run([
    'import qualified Control.Concurrent.MVar as MV',
    'import qualified Data.Map.Strict as Map',
    'import qualified Sound.Tidal.Stream.Types as Types',
    'import qualified Sound.Tidal.Stream.Process as Stock',
    'mp <- MV.newMVar (Map.empty :: PlayMap)',
    'fx <- MV.newMVar (id :: ControlPattern -> ControlPattern)',
    'controls <- MV.newMVar (Map.empty :: ValueMap)',
    'let tidal = Types.Stream defaultConfig controls (error "CLOCK") Nothing mp fx []',
    'let p i raw = Stock.updatePattern tidal i 144 raw',
    ...Array.from({length:16},(_,i)=>'let d'+(i+1)+' = p '+(i===0?2:i+1)),
    'let early = d1',
    'let report label = MV.readMVar mp >>= \\m -> putStrLn (label ++ show [(k,length (psHistory v)) | (k,v) <- Map.toAscList m])',
    'let it = 789 :: Int'
  ])
}

test('explicit session binding captures originals, stops, renews and refuses later edits',async t=>{
  await fixture(t,async f=>{
    await inertSession(f)
    const a=new Association({clear(){},select(){return {dispose(){}}}},()=>{})
    try {
      a.configure(false)
      await a.enableSession()
      assert.equal(a.enabled,false)
      const out=await f.run(['let late = d1','r0 <- report "BEFORE"','r1 <- d1 (s "bd")','r2 <- early (s "hh")','r3 <- report "BOUND"','r4 <- print it'])
      assert.match(out,/BEFORE\[\]/)
      assert.match(out,/BOUND\[\("1",1\),\("2",1\)\]/)
      assert.match(out,/789/)
      await a.enableSession()
      await f.run(['off <- timelineStop','a1 <- late (s "hh")','a2 <- timelineRestart','a3 <- d1 (s "hh")','a4 <- report "STOPPED"'])
      assert.match(f.logs(),/STOPPED\[\("1",1\),\("2",3\)\]/)
      await a.enableSession()
      await f.run(['a5 <- d1 (s "hh")','a6 <- report "RENEWED"','let d1 = p 7'])
      assert.match(f.logs(),/RENEWED\[\("1",2\),\("2",3\)\]/)
      await assert.rejects(a.enableSession(),/definitions changed/)
      await f.run(['a7 <- d1 (s "hh")','a8 <- report "CUSTOM"','a9 <- timelineStop'])
      assert.match(f.logs(),/CUSTOM.*\("7",1\)/)
      assert.doesNotMatch(f.logs(),/error:|\*\*\* Exception/)
    } catch(error) {
      throw Error(error.message+'\n'+f.logs().slice(-3500))
    } finally { a.dispose() }
  })
})

test('explicit session binding revokes a queued activation on lost ownership',async t=>{
  await fixture(t,async f=>{
    await inertSession(f)
    const a=new Association({clear(){},select(){return {dispose(){}}}},()=>{})
    const write=f.ghci.writeLine
    let queued
    f.ghci.writeLine=line=>{
      if (!line.includes('TIMELINE_ENABLED_')) return write(line)
      queued=line
      a.conflict()
      throw Error('Canceled queued activation')
    }
    try {
      const first=a.enableSession()
      await assert.rejects(a.enableSession(),/already in progress/)
      await assert.rejects(first,/Canceled queued activation/)
      assert(queued)
      write(queued)
      await f.run(['q1 <- d1 (s "hh")','q2 <- report "REVOKED"','q3 <- timelineStop'])
      assert.match(f.logs(),/REVOKED\[\("2",1\)\]/)
      await assert.rejects(a.enableSession(),/fresh interpreter/)
    } finally { a.dispose() }
  })
})
