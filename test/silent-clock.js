'use strict'
const assert = require('assert').strict
const path = require('path')
const fs = require('fs')
const {spawn} = require('child_process')
const {randomBytes} = require('crypto')
const {delay} = require('./panel')

// Real TidalCycles package and Eval commands, silent GHCi, Clock IPC and
// transport. Only the Clock registry/owner and interpreter transport are fixtures.
module.exports = async function silentClock(root,main,check,paired = false, beforeRebind = null) {
  const {Bridge} = require(path.join(root,'bridge'))
  const {position} = require(path.join(root,'position'))
  const transport = require(path.join(root,'transport'))
  const token = randomBytes(16).toString('hex')
  const dir = path.join(root,'clock-ipc-'+token)
  const child = spawn('ghci',['-ignore-dot-ghci','-v0','-package-env',path.join(root,'live.env')],{
    cwd:root,env:{PATH:process.env.PATH,HOME:root,TMPDIR:path.join(root,'tmp'),
      LANG:'en_US.UTF-8',TIDAL_PULSAR_CLOCK_DIR:dir}
  })
  let out='',err=''
  child.stdout.on('data',b=>{out+=b})
  child.stderr.on('data',b=>{err+=b})
  child.stdin.on('error',e=>{err+=e.message})
  const closed = new Promise(resolve=>child.once('close',resolve))
  const writes = []
  const ghci = {process:child,writeLine:line=>{
    writes.push(line)
    return child.stdin.write(line+'\n')
  }}
  const owner = {session:ghci,token,bridge:new Bridge(dir,token),span:160}
  owner.transport = transport(owner,()=>owner.session)
  const original = atom.packages.getActivePackage
  const tidal = original.call(atom.packages,'tidalcycles').mainModule
  assert.ok(tidal.repl)
  assert.equal(tidal.repl.ghci,null)
  tidal.repl.ghci = ghci
  tidal.status.reset()
  const packages = {'pulsar-tidal-clock':{mainModule:owner}}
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
    if (main) subscription = main.consumeClock(owner.transport.api)
    timer = setInterval(sample,100)
    ghci.writeLine(':script silent.ghci\nlet tidalPulsarToken = "'+token+'"\n:script clock.tidal')
    await wait(()=>out.includes('GROUP_RETURNED') && owner.snapshot?.status==='online')
    assert.doesNotMatch(err,/error:|exception/i)
    assert.equal(owner.snapshot.link,false)
    if (paired) {
      ghci.writeLine('p5Start')
      await wait(()=>out.includes('P5_STARTED') && owner.snapshot?.status==='online' && owner.snapshot.cycle>=0 && owner.snapshot.cycle<1)
      await check({
        cycle: () => owner.snapshot?.cycle,
        takeWrites: () => writes.splice(0),
        errorSeen: fragment => wait(()=>err.includes(fragment)),
        errors: () => err,
        childPid: child.pid,
        verifySend: async label => {
          assert.match(label,/^[A-Za-z0-9_]+$/)
          ghci.writeLine('putStrLn "'+label+'"')
          await wait(()=>out.includes(label))
        }
      })
      return
    }
    if (beforeRebind) await beforeRebind()
    const current = ()=>main.arrangementClock.read(main.getArrangement().result)
    await wait(()=>current()?.cycle>=0)
    const start = current().cycle
    await wait(()=>current()?.cycle>start+0.25)
    await check({
      takeWrites: () => writes.splice(0),
      errorSeen: fragment => wait(()=>err.includes(fragment)),
      verifySend: async () => {
        ghci.writeLine('putStrLn "COMMANDS_RETURNED"')
        await wait(()=>out.includes('COMMANDS_RETURNED'))
      },
      noInterpreterErrors: () => assert.doesNotMatch(err,/error:|exception/i)
    })
    ghci.writeLine('streamSetCycle tidal 48')
    await wait(()=>current()?.cycle>=48)
    const head = main.arrangement.playhead
    const fraction = ()=>parseFloat(head.style.left)/main.arrangement.contentWidth
    await wait(()=>!head.hidden && fraction()>=0.3 && fraction()<0.34)
    ghci.writeLine('streamResetCycles tidal')
    await wait(()=>current()!=null && current().cycle<5)
    await wait(()=>!head.hidden && fraction()<0.04)
  } finally {
    clearInterval(timer)
    owner.transport.dispose()
    subscription?.dispose()
    atom.packages.getActivePackage = original
    tidal.repl.ghci = null
    if(child.exitCode===null)child.kill('SIGKILL')
    await closed
    if (paired) {
      fs.writeFileSync(path.join(process.env.P5_OUT,'ghci.stdout'),out)
      fs.writeFileSync(path.join(process.env.P5_OUT,'ghci.stderr'),err)
    }
  }
}
