'use strict'
const fs = require('fs')
const path = require('path')
const os = require('os')
const {createHash} = require('crypto')
const {spawn} = require('child_process')
const {launcher} = require('./launch')
const boot = require('./boot')

const modules = ['Timeline','TimelinePublisher','TimelineLaunch']
const files = [...modules.flatMap(m=>['.hs','.hi','.o'].map(ext=>m+ext)),
  'packages','BootTidal.hs','ghci','ghc-pkg','checksums']
const hash = value => createHash('sha256').update(value).digest('hex')
const write = (file,data,mode=0o600) => fs.writeFileSync(file,data,{flag:'wx',mode})
const read = file => {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid())
    throw Error('Unexpected setup file')
  return fs.readFileSync(file)
}
function privateDir(dir) {
  const s = fs.lstatSync(dir)
  if (!s.isDirectory() || (s.mode&0o7777)!==0o700 || s.uid!==process.getuid() ||
      fs.realpathSync.native(dir)!==dir) throw Error('Expected a private Timeline directory')
}
function run(exe,args,cwd,input) {
  return new Promise((resolve,reject)=>{
    const child = spawn(exe,args,{cwd,env:{...process.env,TMPDIR:cwd},timeout:30000,
      stdio:[input ? 'pipe' : 'ignore','pipe','pipe']})
    let log = ''
    child.on('error',reject)
    child.stdin?.on('error',reject)
    for (const pipe of [child.stdout,child.stderr]) pipe.on('data',s=>{log+=s})
    child.on('close',code=>{
      if (code || code===null || /error:|\*\*\* Exception/.test(log))
        reject(Error('GHCi verification failed. Check the compiler and package environment.'))
      else resolve(log)
    })
    child.stdin?.end(input)
  })
}

function versions(log) {
  const ids = [...log.matchAll(/-package-id (tdl(?:-cr)?-[^\s]+)/g)]
    .map(m=>m[1]).filter(id=>/^tdl-(cr-)?\d/.test(id)).sort()
  if (!log.includes('GHCi, version 9.6.7:') ||
      String(ids)!=='tdl-1.10.1-77a62669,tdl-cr-1.10.1-51f917de')
    throw Error('Requires GHCi 9.6.7 with Tidal and core 1.10.1 loaded')
  return ids
}

function verify(dir) {
  privateDir(dir)
  const info = JSON.parse(read(path.join(dir,'receipt.json')))
  if (!path.basename(dir).startsWith('v1-'+info.key+'-')) throw Error('Invalid build key')
  for (const [file,digest] of Object.entries(info.compilerFiles)) {
    if (hash(read(file))!==digest) throw Error('Compiler installation changed')
  }
  for (const name of files) {
    const file = path.join(dir,name)
    if (hash(read(file))!==info.hashes[name]) throw Error('Changed Timeline artifact: '+name)
    if (name==='ghci' || name==='ghc-pkg') fs.accessSync(file,fs.constants.X_OK)
  }
  return info
}

function verifyPair(dir,bootFile) {
  const info = verify(dir)
  if (!path.isAbsolute(bootFile) || hash(read(bootFile))!==info.hashes['BootTidal.hs'])
    throw Error('Boot does not match this build')
}

async function build(root,options) {
  const script = boot.profile(options)
  if (!fs.existsSync(root)) fs.mkdirSync(root,{mode:0o700})
  privateDir(root)
  if (process.platform!=='darwin' || process.arch!=='arm64' || /["`$\\~:\r\n]/.test(root))
    throw Error('Use a normal Darwin arm64 config path without shell metacharacters')
  const ghci = fs.realpathSync.native((await run('/usr/bin/which',['ghci'],root,'')).trim())
  const pkg = fs.realpathSync.native(path.join(path.dirname(ghci),'ghc-pkg'))
  const compilerFiles = {}
  for (const file of [ghci,path.resolve(ghci,'../ghc-9.6.7'),
    path.resolve(ghci,'../../lib/ghc-9.6.7/bin/ghc-9.6.7')]) {
    if (/[\r\n\\]/.test(file)) throw Error('Unsupported compiler path')
    compilerFiles[file]=hash(read(file))
  }
  const env = process.env.GHC_ENVIRONMENT ||
    path.join(os.homedir(),'.ghc/aarch64-darwin-9.6.7/environments/default')
  if (!path.isAbsolute(env)) throw Error('Use an absolute GHC environment file')
  const packages = fs.readFileSync(env)
  const flags = ['-ignore-dot-ghci','-fobject-code','-package-env']
  const ids = versions(await run(ghci,[...flags,env],root,':show packages\n:quit\n'))
  const sources = modules.map(m=>fs.readFileSync(path.join(__dirname,'../haskell',m+'.hs'),'utf8'))
  const key = hash(JSON.stringify([compilerFiles,pkg,ids,hash(packages),sources,script,String(launcher)]))
  for (const name of fs.readdirSync(root)) {
    if (!name.startsWith('v1-'+key+'-')) continue
    const dir = path.join(root,name)
    try {
      if (verify(dir).key===key) return dir
    } catch { /* Preserve modified or incomplete builds. */ }
  }
  const dir = fs.mkdtempSync(path.join(root,'v1-'+key+'-'))
  const file = name => path.join(dir,name)
  try {
    modules.forEach((m,i)=>write(file(m+'.hs'),sources[i]))
    write(file('packages'),packages)
    const log = await run(ghci,[...flags,file('packages'),'TimelineLaunch.hs'],dir,
      ':show packages\n:show modules\n:quit\n')
    if (String(versions(log))!==String(ids) || !modules.every(m=>log.includes(m+'.hs, '+m+'.o')))
      throw Error('Could not confirm all Timeline object modules')
    write(file('BootTidal.hs'),script)
    write(file('ghc-pkg'),`#!/bin/sh\nexec '${pkg.replace(/'/g,"'\\''")}' "$@"\n`,0o700)
    const hashes = {}
    for (const name of files.slice(0,-1)) if (name!=='ghci') hashes[name]=hash(read(file(name)))
    write(file('checksums'),Object.entries({...hashes,...compilerFiles}).map(([n,h])=>h+'  '+n+'\n').join(''))
    hashes.checksums=hash(read(file('checksums')))
    write(file('ghci'),launcher(dir,ghci,hashes),0o700)
    hashes.ghci=hash(read(file('ghci')))
    write(file('receipt.json'),JSON.stringify({key,ids,compiler:'9.6.7',compilerFiles,hashes}))
    verify(dir)
    return dir
  } catch (error) {
    for (const name of files) {
      try { fs.unlinkSync(file(name)) } catch {}
    }
    try { fs.rmdirSync(dir) } catch {}
    throw error
  }
}

const settings = ['ghciPath','bootTidalPath'].map(k=>'tidalcycles.'+k)
const paths = dir => ['ghci','BootTidal.hs'].map(n=>path.join(dir,n))
function idle() {
  const p = atom.packages.getActivePackage('tidalcycles')?.mainModule?.repl?.ghci?.process
  if (p && p.exitCode===null && p.signalCode===null)
    throw Error('Close this interpreter before changing setup.')
}
class Setup {
  constructor() {
    this.root = path.join(fs.realpathSync.native(atom.getConfigDirPath()),'tidal-timeline')
    this.record = path.join(this.root,'selection.json')
  }
  async prepare(options) {
    idle()
    if (this.busy) throw Error('Setup is already running')
    this.busy = true
    this.dir = null
    try { return this.dir = await build(this.root,options) }
    finally { this.busy = false }
  }
  select(options) {
    idle()
    if (!this.dir || this.busy) throw Error('Run Setup first.')
    privateDir(this.root)
    if (verify(this.dir).hashes['BootTidal.hs']!==hash(boot.profile(options)))
      throw Error('Boot settings changed. Run Setup again.')
    // Before activation, tidalcycles 4.3.0 has not registered its Default setting.
    const interpreter = atom.config.get('tidalcycles.interpreter')
    const implicitDefault = interpreter===undefined &&
      atom.packages.getLoadedPackage('tidalcycles')?.metadata.version==='4.3.0'
    if (interpreter!=='default' && !implicitDefault)
      throw Error('Select the default tidalcycles interpreter first.')
    const prior = settings.map(k=>atom.config.get(k) ?? null)
    if (fs.existsSync(this.record)) {
      const saved = this.selection()
      if (saved.name===path.basename(this.dir) && paths(this.dir).every((v,i)=>prior[i]===v)) return
      throw Error('Choose Restore Boot before switching profiles.')
    }
    if (prior.some(v=>v?.startsWith(this.root+'/'))) throw Error('Restore original paths first.')
    write(this.record,JSON.stringify({name:path.basename(this.dir),prior}))
    try {
      restore(paths(this.dir))
    } catch (error) {
      restore(prior)
      fs.unlinkSync(this.record)
      throw error
    }
  }
  remove() {
    idle()
    if (this.busy) throw Error('Setup is running')
    if (!fs.existsSync(this.root)) return
    privateDir(this.root)
    const locks = []
    try {
      for (const name of fs.readdirSync(this.root)) {
        if (!/^v1-[a-f0-9]{64}-\w{6}$/.test(name)) continue
        const dir = path.join(this.root,name)
        privateDir(dir)
        if (!fs.existsSync(path.join(dir,'receipt.json'))) continue
        const lock = path.join(dir,'.removing')
        write(lock,'')
        locks.push(lock)
        for (const entry of fs.readdirSync(dir)) {
          if (!entry.startsWith('launch-')) continue
          const root = path.join(dir,entry)
          privateDir(root)
          const pid = Number(read(path.join(root,'owner')))
          if (!Number.isSafeInteger(pid) || pid<2) throw Error('Unverified launch owner')
          try { process.kill(pid,0) } catch(error) {
            if (error.code==='ESRCH') continue
            throw error
          }
          throw Error('Close all Timeline interpreters before removal.')
        }
      }
      this.restoreAndRemove(locks.map(file=>path.dirname(file)))
    } finally {
      for (const file of locks) {
        fs.unlinkSync(file)
        try { fs.rmdirSync(path.dirname(file)) } catch {}
      }
    }
  }
  selection() {
    const {name,prior} = JSON.parse(read(this.record))
    if (!/^v1-[a-f0-9]{64}-\w{6}$/.test(name) || !Array.isArray(prior) || prior.length!==2 ||
        prior.some(v=>v!==null && (typeof v!=='string' || v.startsWith(this.root+'/'))))
      throw Error('Invalid selection record')
    return {name,prior}
  }
  restoreBoot() {
    idle()
    if (this.busy) throw Error('Setup is running')
    privateDir(this.root)
    if (fs.existsSync(this.record)) {
      const {name,prior} = this.selection()
      const selected = paths(path.join(this.root,name))
      if (settings.some((k,i)=>atom.config.get(k)!==selected[i] && !matches(k,prior[i])))
        throw Error('Boot settings changed. Restore the selected paths before removal.')
      const before = settings.map(k=>atom.config.get(k) ?? null)
      try { restore(prior) }
      catch (error) {
        restore(before)
        throw error
      }
      fs.unlinkSync(this.record)
    }
    if (settings.some(k=>atom.config.get(k)?.startsWith(this.root+'/')))
      throw Error('Restore your previous boot paths before removal.')
  }
  restoreAndRemove(locked) {
    this.restoreBoot()
    this.dir = null
    for (const dir of locked) {
      const name = path.basename(dir)
      let info
      try {
        privateDir(dir)
        info = JSON.parse(read(path.join(dir,'receipt.json')))
        if (name.slice(3,67)!==info.key) continue
      } catch { continue }
      for (const file of files) {
        const target = path.join(dir,file)
        try {
          if (hash(read(target))===info.hashes[file]) fs.unlinkSync(target)
        } catch { /* Preserve substituted entries. */ }
      }
      fs.unlinkSync(path.join(dir,'receipt.json'))
      try { fs.rmdirSync(dir) } catch { /* Never recursively delete private launches. */ }
    }
  }
}
// tidalcycles registers empty-string defaults when activated, even if
// the setting was absent at selection time.
function matches(key,value) {
  return (atom.config.get(key) || '') === (value || '')
}
function restore(prior) {
  settings.forEach((k,i)=>{
    if (matches(k,prior[i])) return
    const result = prior[i]===null ? atom.config.unset(k) : atom.config.set(k,prior[i])
    if (result===false || !matches(k,prior[i])) throw Error('Could not restore boot settings')
  })
}
module.exports = {Setup,build,verify,verifyPair,versions}
