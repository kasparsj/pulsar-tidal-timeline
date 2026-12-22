'use strict'
const fs = require('fs')
const path = require('path')
const os = require('os')
const {randomBytes} = require('crypto')
const {setTimeout:delay} = require('timers/promises')
const {promisify} = require('util')
const exec = promisify(require('child_process').execFile)

function current() {
  const pkg = atom.packages.getActivePackage('tidalcycles')
  if (pkg?.metadata.version !== '4.3.0' ||
      atom.config.get('tidalcycles.interpreter') !== 'default') return
  const ghci = pkg.mainModule?.repl?.ghci
  const child = ghci?.process
  if (typeof ghci?.writeLine === 'function' && child?.stdin?.writable &&
      Number.isSafeInteger(child.pid) && child.pid > 1 &&
      child.exitCode === null && child.signalCode === null && !child.killed)
    return {ghci,child,exe:pkg.mainModule?.ghc?.interactivePath}
}

function stillCurrent({ghci,child,assertReserved}) {
  assertReserved?.()
  const now = current()
  if (now?.ghci !== ghci || now.child !== child) throw Error('Tidal session changed')
}

async function processRows(pids) {
  const {stdout:output}=await exec('/bin/ps',['-ww','-p',pids.join(','),'-o','pid=,ppid=,lstart=,command='],
    {encoding:'utf8',timeout:1000,env:{...process.env,LC_ALL:'C'}})
  const rows=new Map()
  for (const line of output.trim().split('\n')) {
    const m=line.trim().match(/^(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+(.+)$/)
    if (!m || rows.has(Number(m[1]))) throw Error('Unverified interpreter process')
    rows.set(Number(m[1]),{parent:Number(m[2]),started:m[3],command:m[4]})
  }
  if (rows.size!==pids.length || pids.some(pid=>!rows.has(pid)))
    throw Error('Interpreter process disappeared')
  return rows
}

function interactive(row) {
  return /\/ghc-9\.6\.7\s+.*(?:^|\s)--interactive(?:\s|$)/.test(row.command)
}

async function carrier(target) {
  stillCurrent(target)
  const pid=target.child.pid
  const row=(await processRows([pid])).get(pid)
  stillCurrent(target)
  if (row.parent!==process.pid) throw Error('Unverified renderer GHCi child')
  if (!interactive(row)) {
    const configured=target.exe?.replaceAll('"','')
    if (!configured || !path.isAbsolute(configured) || path.basename(configured)!=='ghci' ||
        row.command!==configured) throw Error('Unverified GHCi supervisor')
  }
  return row
}

async function verifyProcess(target,pid,expectedCarrier,expectedInterpreter) {
  stillCurrent(target)
  const carrierPid=target.child.pid
  const rows=await processRows(pid===carrierPid?[pid]:[carrierPid,pid])
  const outer=rows.get(carrierPid),inner=rows.get(pid)
  if (outer.parent!==process.pid ||
      JSON.stringify(outer)!==JSON.stringify(expectedCarrier) ||
      !interactive(inner) ||
      (pid!==carrierPid && inner.parent!==carrierPid) ||
      (pid===carrierPid && !interactive(outer)) ||
      (pid!==carrierPid && interactive(outer)) ||
      (expectedInterpreter && JSON.stringify(inner)!==JSON.stringify(expectedInterpreter)))
    throw Error('Unverified or replaced GHCi process (requires GHC 9.6.7)')
  stillCurrent(target)
  return inner
}

function privateRoot(root) {
  const s = fs.lstatSync(root)
  if (!s.isDirectory() || s.uid !== process.getuid() || (s.mode & 0o7777) !== 0o700 ||
      fs.realpathSync.native(root) !== root) throw Error('Unsafe launch directory')
  return s
}

async function selection(launch) {
  const {root,id,ino,dev,pid,child} = launch
  stillCurrent(launch)
  await verifyProcess(launch,pid,launch.carrierRow,launch.interpreterRow)
  const stat = privateRoot(root)
  if (child.pid !== launch.carrierPid || stat.ino !== ino || stat.dev !== dev) throw Error('Launch replaced')
  const {O_RDONLY,O_NOFOLLOW,O_NONBLOCK} = fs.constants
  const fd = fs.openSync(path.join(root,'selection'),O_RDONLY|O_NOFOLLOW|O_NONBLOCK)
  try {
    const s = fs.fstatSync(fd)
    if (!s.isFile() || s.uid !== process.getuid() || s.nlink !== 1 ||
        (s.mode & 0o7777) !== 0o600 || s.size > 128) throw Error('Unsafe handshake')
    const data = Buffer.alloc(129)
    const n = fs.readSync(fd,data,0,data.length,0)
    const [launchId,session,...extra] = data.toString('utf8',0,n).split(' ')
    if (n !== s.size || extra.length || launchId !== id ||
        !new RegExp(`^p-${pid}-[0-9a-f]{32}$`).test(session)) throw Error('Wrong launch')
    const after = privateRoot(root)
    if (after.ino !== ino || after.dev !== dev) throw Error('Launch replaced')
    return session
  } finally { fs.closeSync(fd) }
}

// A marker wraps only this probe's output. Named IO bindings preserve the
// user's GHCi `it`. The process event API coalesces stdout and stderr separately.
function exchange(target,lines,nonce,timeout=20000) {
  const {ghci,child} = target
  const alias = 'TimelineProbe'+nonce
  const begin = 'TIMELINE_BEGIN_'+nonce
  const pidMarker='TIMELINE_PID_'+nonce
  const pidEnd='TIMELINE_PID_END_'+nonce
  const end = 'TIMELINE_END_'+nonce
  return new Promise((resolve,reject) => {
    let output='',errors='',timer,settleTimer,finished=false
    const finish = (error,result) => {
      if (finished) return
      finished=true
      clearTimeout(timer)
      clearTimeout(settleTimer)
      ghci.removeListener('stdout',onOutput)
      ghci.removeListener('stderr',onError)
      child.removeListener('exit',onExit)
      error ? reject(error) : resolve(result)
    }
    const onExit = () => finish(Error('GHCi exited during Timeline attachment'))
    const onError = value => { errors = (errors+value).slice(-65536) }
    const onOutput = value => {
      output += value
      // Retain a bounded prefix-free stream until the challenge arrives.
      const offset=output.indexOf(begin)
      if (offset >= 0) output=output.slice(offset)
      else output=output.slice(-65536)
      const marker=output.indexOf(end)
      if (offset >= 0 && marker >= 0 && !settleTimer)
        settleTimer=setTimeout(()=>{
          try {
            stillCurrent(target)
            const body=output.slice(begin.length,marker)
            const a=body.indexOf(pidMarker),b=body.indexOf(pidEnd)
            const match=a<0 || b<=a ? null : body.slice(a+pidMarker.length,b).match(/(?:^|\s)(\d+)\r?\n/)
            const pid=Number(match?.[1])
            if (!Number.isSafeInteger(pid) || pid<=1) throw Error('Missing interpreter process proof')
            finish(null,{pid,body,stderrObserved:Boolean(errors.trim())})
          } catch(error) { finish(error) }
        },100)
      else if (output.length > 262144) finish(Error('Timeline probe output exceeded limit'))
    }
    try {
      stillCurrent(target)
      ghci.on('stdout',onOutput)
      ghci.on('stderr',onError)
      child.once('exit',onExit)
      timer=setTimeout(()=>finish(Error('Timed out waiting for GHCi attachment')),timeout)
      stillCurrent(target)
      ghci.writeLine([
        `import qualified System.IO as ${alias}`,
        `timelineProbe${nonce}Begin <- ${alias}.putStrLn "${begin}"`,
        ...lines,
        `import qualified System.Posix.Process as TimelineProcess${nonce}`,
        `timelineProbe${nonce}Pid <- TimelineProcess${nonce}.getProcessID`,
        `timelineProbe${nonce}PidMarker <- ${alias}.putStrLn "${pidMarker}"`,
        `timelineProbe${nonce}PidPrint <- ${alias}.print timelineProbe${nonce}Pid`,
        `timelineProbe${nonce}PidEnd <- ${alias}.putStrLn "${pidEnd}"`,
        `timelineProbe${nonce}End <- ${alias}.putStrLn "${end}"`
      ].join('\n'))
    } catch (error) { finish(error) }
  })
}

function checkEnvironment(output) {
  const packages=output.match(/-package-id\s+tdl(?:-cr)?-\d\S*/g) || []
  const required=new Set(['tdl','tdl-cr'])
  for (const id of packages) {
    const match=/^-package-id\s+(tdl(?:-cr)?)-(\d+(?:\.\d+)*)-[a-zA-Z0-9]+$/.exec(id)
    if (!match || !required.delete(match[1])) throw Error('Invalid or duplicate Tidal package ID')
    const [major,minor=0,patch=0]=match[2].split('.').map(Number)
    if (major<1 || (major===1 && (minor<10 || (minor===10 && patch<1))))
      throw Error('Timeline requires Tidal and tidal-core >= 1.10.1')
  }
  if (required.size) throw Error('Timeline requires Tidal and tidal-core >= 1.10.1')
  const language=[...output.matchAll(/base language is: ([^\r\n]+)\r?\nwith the following modifiers:\r?\n((?:  -X[^\r\n]+\r?\n)*)/g)]
  if (language.length!==2 || language.some(m=>m[1]!=='GHC2021'))
    throw Error('Unsupported GHCi language settings')
  const [regular,interactive]=language.map(m=>m[2].trim().split(/\s+/).sort().join(' '))
  const standard=regular==='-XOverloadedStrings' &&
    interactive==='-XExtendedDefaultRules -XNoMonomorphismRestriction -XOverloadedStrings'
  // FlexibleContexts is already part of GHC2021.
  const groove=regular==='-XNoMonomorphismRestriction -XOverloadedStrings -XPatternSynonyms' &&
    interactive==='-XExtendedDefaultRules -XNoMonomorphismRestriction -XOverloadedStrings -XPatternSynonyms'
  if (!standard && !groove)
    throw Error(`Unsupported GHCi language modifiers (regular: ${regular}, interactive: ${interactive})`)
  const prelude=[...output.matchAll(/(?:^|\n)(?:[^\r\n]*>[ \t]*)?import Prelude(?=[ \t\r\n]|$)([^\r\n]*)/g)].map(m=>m[1].trim())
  // :load exposes the interpreted module's scope instead of listing an implicit Prelude.
  const modulePrelude=!prelude.length && /^(?:[^\r\n]*>[ \t]*)?:module \+\*[A-Z][\w'.]* -- added automatically\r?$/m.test(output)
  if ((!prelude.length && !modulePrelude) || prelude.some(s=>s!=='' && s!=='-- implicit'))
    throw Error('Unsupported Prelude import context')
  return {modulePrelude}
}

const attemptsKey = Symbol.for('tidal-timeline.attachment-attempts.v1')
const attempts = globalThis[attemptsKey] || (globalThis[attemptsKey] = new WeakSet())

async function attach(target,assertReserved,signal) {
  target={...target,assertReserved}
  stillCurrent(target)
  if (attempts.has(target.child)) throw Error('Timeline already attempted attachment in this GHCi')
  attempts.add(target.child)
  // A fresh renderer child may still be exec'ing GHCi or its supervisor.
  // Retry only this read-only check, before any probe or user binding is sent.
  let carrierRow
  for (let attempt=0;attempt<4;attempt++) {
    try { carrierRow=await carrier(target); break }
    catch(error) {
      stillCurrent(target)
      if (attempt===3) throw error
      await delay(100)
    }
  }
  const nonce=randomBytes(16).toString('hex')
  const proof=await exchange(target,[':show packages',':show language',':showi language',':show imports'],nonce)
  stillCurrent(target)
  const {modulePrelude}=checkEnvironment(proof.body)
  const pid=proof.pid
  const interpreterRow=await verifyProcess(target,pid,carrierRow)
  stillCurrent(target)
  const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'timeline-attach-'))
  const {ino,dev}=privateRoot(root)
  const launch={...target,root,id:path.basename(root),ino,dev,pid,carrierPid:target.child.pid,carrierRow,interpreterRow}
  target.child.once('exit',()=>{
    try {
      const after=privateRoot(root)
      if(after.dev===dev && after.ino===ino) fs.rmSync(root,{recursive:true})
    } catch {}
  })
  const script=path.join(root,'attach.ghci')
  const prefix='Timeline'+nonce+'Internal'
  const lower='timeline'+nonce+'Internal'
  const source=fs.readFileSync(path.join(__dirname,'../haskell/Timeline.ghci'),'utf8')
  if (source.split('__TIMELINE_ROOT__').length!==2) throw Error('Invalid Timeline attachment script')
  const witnessMarker='TIMELINE_WITNESS_'+nonce
  // The guard runs this proof only after its collision check succeeds. A
  // publisher selection alone does not demonstrate that the public bindings
  // completed. Do not query an existing user witness when the guard declines.
  const witnessProof=[
    `import qualified System.IO as TimelineWitness${nonce}`,
    `${lower}WitnessProof <- tidalStreamWitnessV1 tidal`,
    `${lower}WitnessMarker <- TimelineWitness${nonce}.putStrLn (${JSON.stringify(witnessMarker+' ')} ${prefix}Prelude.++ ${lower}WitnessProof)`
  ].join('\n')
  // Never widen the unqualified scope of a loaded score.
  const body=modulePrelude ? source.replace(/^import Prelude\n/m,'') : source
  fs.writeFileSync(script,body.replaceAll('TLInternal',prefix)
    .replaceAll('tlInternal',lower).replace('__TIMELINE_ROOT__',()=>JSON.stringify(root))+'\n'+witnessProof+'\n',
    {mode:0o600,flag:'wx'})
  // Guard public names, including the witness and lifecycle bindings. Private
  // declarations use a fresh nonce and never depend on an existing binding.
  const names=[...Array.from({length:16},(_,i)=>'t'+(i+1)),
    'tidalStreamWitnessV1','timelineStop','timelineRestart']
  const th='TimelineTH'+nonce
  const prelude='TimelinePrelude'+nonce
  // Compare names without evaluating the user's bindings or changing their imports.
  const scopeCheck=modulePrelude
    ? `['id,'map,'return,'print] ${prelude}.== ['${prelude}.id,'${prelude}.map,'${prelude}.return,'${prelude}.print] ${prelude}.&& `
    : ''
  const guard=[
    `import qualified Language.Haskell.TH as ${th}`,
    `import qualified Prelude as ${prelude}`,
    ...(modulePrelude ? [] : ['import Prelude']),
    ':set -XTemplateHaskell',
    `:cmd ${prelude}.return $(do { ns <- ${prelude}.mapM ${th}.lookupValueName ${JSON.stringify(names)}; ${th}.stringE (if ${scopeCheck}${prelude}.all (${prelude}.== ${prelude}.Nothing) ns then ${JSON.stringify(':script '+JSON.stringify(script))} else "") })`,
    ':set -XNoTemplateHaskell -XNoTemplateHaskellQuotes'
  ]
  // The pending inode is revocable even after writeLine enqueues the script.
  // An accepted marker retains that identity and is the synchronous handoff
  // point. Never delete an inode we did not create.
  stillCurrent(target)
  const pending=path.join(root,'pending'), accepted=path.join(root,'accepted')
  const fd=fs.openSync(pending,'wx',0o600)
  let pin
  try {
    pin=fs.fstatSync(fd)
    fs.writeFileSync(fd,nonce)
  } catch(error) {
    fs.closeSync(fd)
    try {
      const current=fs.lstatSync(pending)
      if(pin && current.dev===pin.dev && current.ino===pin.ino) fs.unlinkSync(pending)
    } catch {}
    throw error
  }
  fs.closeSync(fd)
  let committed=false
  const ownedPending=()=>{
    const currentRoot=privateRoot(root)
    if(currentRoot.dev!==dev || currentRoot.ino!==ino) throw Error('Launch replaced')
    const entry=fs.lstatSync(pending)
    if(!entry.isFile() || entry.dev!==pin.dev || entry.ino!==pin.ino)
      throw Error('Pending Timeline authorization replaced')
    return entry
  }
  const verifyPending=()=>{
    const entry=ownedPending()
    if(entry.uid!==process.getuid() || (entry.mode & 0o7777)!==0o600 ||
        entry.nlink!==1 || entry.size!==nonce.length ||
        fs.readFileSync(pending,'utf8')!==nonce)
      throw Error('Invalid pending Timeline authorization')
  }
  const revoke=()=>{
    if(committed) return
    try {
      ownedPending()
      fs.unlinkSync(pending)
    } catch {}
  }
  signal?.addEventListener('abort',revoke,{once:true})
  try{
    if(signal?.aborted) {
      revoke()
      throw Error('Timeline ownership conflict')
    }
    const attached=await exchange(target,[...guard,':show packages',':show language',':showi language',':show imports'],randomBytes(16).toString('hex'))
    stillCurrent(target)
    if (attached.pid!==pid) throw Error('Interpreter changed during attachment')
    await verifyProcess(target,pid,carrierRow,interpreterRow)
    stillCurrent(target)
    const after=privateRoot(root)
    if (after.dev !== dev || after.ino !== ino) throw Error('Launch replaced')
    fs.unlinkSync(script)
    stillCurrent(target)
    let token
    try { token=await selection(launch) }
    catch(error) {
      if (error.code==='ENOENT') throw Error('Timeline could not verify attachment (binding collision or unavailable stream); check the Tidal console')
      throw error
    }
    stillCurrent(target)
    const witness=attached.body.match(new RegExp(witnessMarker+' (p-\\d+-[a-f0-9]{32})\\r?\\n'))
    if (!witness || witness[1]!==token)
      throw Error('Timeline public stream witness was not verified; check the Tidal console')
    if (checkEnvironment(attached.body).modulePrelude!==modulePrelude)
      throw Error('Prelude context changed during attachment')
    launch.stderrObserved=proof.stderrObserved || attached.stderrObserved
    // No asynchronous gap between ownership check and commit.
    if(signal?.aborted) throw Error('Timeline ownership conflict')
    stillCurrent(target)
    verifyPending()
    try {
      fs.lstatSync(accepted)
      throw Error('Unexpected accepted Timeline authorization')
    } catch(error) {
      if(error.code!=='ENOENT') throw error
    }
    fs.renameSync(pending,accepted)
    committed=true
    return launch
  } finally{
    signal?.removeEventListener('abort',revoke)
    revoke()
  }
}

module.exports={current,attach,selection,checkEnvironment}
