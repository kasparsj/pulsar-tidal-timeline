'use strict'
const assert = require('assert').strict
const path = require('path')
const {spawn} = require('child_process')
const {randomBytes} = require('crypto')
const {delay} = require('./panel')

// Real silent GHCi, Clock IPC and transport. Only the package registry and
// owner lifecycle are fixtures. No normal package activation or artist boot.
module.exports = async function silentClock(root,main,check) {
  const {Bridge} = require(path.join(root,'bridge'))
  const {position} = require(path.join(root,'position'))
  const transport = require(path.join(root,'transport'))
  const token = randomBytes(16).toString('hex')
  const dir = path.join(root,'clock-ipc')
  const child = spawn('ghci',['-ignore-dot-ghci','-v0','-package-env',path.join(root,'live.env')],{
    cwd:root,env:{PATH:process.env.PATH,HOME:root,TMPDIR:path.join(root,'tmp'),
      LANG:'en_US.UTF-8',TIDAL_PULSAR_CLOCK_DIR:dir}
  })
  let out='',err=''
  child.stdout.on('data',b=>{out+=b})
  child.stderr.on('data',b=>{err+=b})
  child.stdin.on('error',e=>{err+=e.message})
  const closed = new Promise(resolve=>child.once('close',resolve))
  const ghci = {process:child,writeLine:line=>child.stdin.write(line+'\n')}
  const owner = {session:ghci,token,bridge:new Bridge(dir,token),span:160}
  owner.transport = transport(owner,()=>owner.session)
  const original = atom.packages.getActivePackage
  const packages = {tidalcycles:{mainModule:{repl:{ghci}}},'pulsar-tidal-clock':{mainModule:owner}}
  const sample = () => {
    owner.snapshot = owner.bridge.read()
    const s = owner.snapshot
    owner.livePosition = s.status==='online'?position(s.cycle,s,160):null
    owner.transport.publish()
  }
  let subscription,timer
  async function wait(predicate) {
    for(let i=0;i<200;i++){
      if(predicate())return
      if(child.exitCode!==null)break
      await delay(50)
    }
    throw Error(JSON.stringify([owner.snapshot?.status,owner.snapshot?.message,out.slice(-300),err.slice(-900)]))
  }
  try {
    atom.packages.getActivePackage = function(name,...args){
      return packages[name] || original.call(this,name,...args)
    }
    subscription = main.consumeClock(owner.transport.api)
    timer = setInterval(sample,100)
    ghci.writeLine(':script silent.ghci\nlet tidalPulsarToken = "'+token+'"\n:script clock.tidal')
    await wait(()=>out.includes('GROUP_RETURNED') && owner.snapshot?.status==='online')
    assert.doesNotMatch(err,/error:|exception/i)
    assert.equal(owner.snapshot.link,false)
    const current = ()=>main.arrangementClock.read(main.getArrangement().result)
    await wait(()=>current()?.cycle>=0)
    const start = current().cycle
    await wait(()=>current()?.cycle>start+0.25)
    await check(async ()=>{
      ghci.writeLine(':{\ndo\n  d2 $ pulseShake # pan "0.4 0.6"\n  putStrLn "PAN_RETURNED"\n:}')
      await wait(()=>out.includes('PAN_RETURNED'))
      assert.doesNotMatch(err,/error:|exception/i)
      ghci.writeLine('d2 notDefinedPhaseFour\n:{\ndo\n  d2 pulseShake\n  putStrLn "FIRST_WRITER_RETURNED"\n  fail "partial-phase-four"\n:}')
      await wait(()=>out.includes('FIRST_WRITER_RETURNED') && err.includes('partial-phase-four') && err.includes('notDefinedPhaseFour'))
      ghci.writeLine('streamSetCycle tidal 48')
      await wait(()=>current()?.cycle>=48)
      const head = main.arrangement.playhead
      const fraction = ()=>parseFloat(head.style.left)/main.arrangement.contentWidth
      await wait(()=>!head.hidden && fraction()>=0.3 && fraction()<0.34)
      ghci.writeLine('streamResetCycles tidal')
      await wait(()=>current()!=null && current().cycle<5)
      await wait(()=>!head.hidden && fraction()<0.04)
    })
  } finally {
    clearInterval(timer)
    owner.transport.dispose()
    subscription?.dispose()
    atom.packages.getActivePackage = original
    if(child.exitCode===null)child.kill('SIGKILL')
    await closed
  }
}
