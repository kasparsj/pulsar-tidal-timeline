'use strict'
const fs = require('fs')
const path = require('path')
const {promisify} = require('util')
const exec = promisify(require('child_process').execFile)

const quote = value => "'" + value.replace(/'/g, "'\\''") + "'"

// tidalcycles invokes this exact executable through /bin/sh. exec keeps
// ownership through ghcup; -tmpdir makes late attachment possible without
// sending commands to a running REPL. Only the launch ID is public.
function launcher(base, ghci, hashes) {
  const digest = (file,sum)=>`[ "$(/usr/bin/shasum -a 256 ${quote(file)} | /usr/bin/cut -d' ' -f1)" = ${quote(sum)} ]`
  return `#!/bin/sh
umask 077
root=${quote(base)}/launch-$(/usr/bin/uuidgen)
unset TIDAL_TIMELINE_ROOT
if ${digest(base+'/packages',hashes.packages)}; then
  export GHC_ENVIRONMENT=${quote(base+'/packages')}
fi
if /bin/mkdir "$root" && echo $$ > "$root/owner" &&
   [ ! -e ${quote(base+'/.removing')} ] &&
   ${digest(base+'/checksums',hashes.checksums)} &&
   (cd ${quote(base)} && /usr/bin/shasum -a 256 -c checksums >/dev/null); then
  export TIDAL_TIMELINE_ROOT="$root"
  exec ${quote(ghci)} -ignore-dot-ghci -fobject-code -tmpdir "$root" -package-env ${quote(base+'/packages')} -i -i${quote(base)} ${quote(base+'/TimelineLaunch.hs')} "$@"
fi
echo "Timeline unavailable: verify setup before the next boot" >&2
unset TIDAL_TIMELINE_ROOT
exec ${quote(ghci)} -ignore-dot-ghci -fobject-code "$@"
`
}

function privateRoot(root) {
  const s = fs.lstatSync(root)
  if (!s.isDirectory() || s.uid !== process.getuid() || (s.mode & 0o7777) !== 0o700 ||
      fs.realpathSync.native(root) !== root) throw Error('Unsafe launch directory')
  return s.ino
}

async function identify(child, base) {
  const options = {timeout:1000}
  const inspect = async pid => (await exec('/bin/ps',
    ['-ww','-p',String(pid),'-o','ppid=,command='],options)).stdout.trim()
  const pid = child.pid
  const command = await inspect(pid)
  if (!command.startsWith(process.pid+' ')) return
  const prefix = ' --interactive -ignore-dot-ghci -fobject-code -tmpdir '+base+'/'
  const index = command.indexOf(prefix)
  if (index < 0) return
  const id = command.slice(index+prefix.length).split(' ')[0]
  if (!/^launch-[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12}$/.test(id)) return
  if (!command.endsWith(`/${id} -package-env ${base}/packages -i -i${base} ${base}/TimelineLaunch.hs`)) return
  const root = path.join(base,id)
  privateRoot(base)
  return {root,pid,id,ino:privateRoot(root)}
}

function selection({root,id,ino,pid}) {
  if (privateRoot(root) !== ino) throw Error('Launch replaced')
  const {O_RDONLY,O_NOFOLLOW,O_NONBLOCK} = fs.constants
  const fd = fs.openSync(path.join(root,'selection'),O_RDONLY|O_NOFOLLOW|O_NONBLOCK)
  try {
    const s = fs.fstatSync(fd)
    if (!s.isFile() || s.uid !== process.getuid() || s.nlink !== 1 ||
        (s.mode & 0o7777) !== 0o600 || s.size > 128) throw Error('Unsafe handshake')
    const data = Buffer.alloc(129)
    const n = fs.readSync(fd,data,0,data.length,0)
    const [launch,session,...extra] = data.toString('utf8',0,n).split(' ')
    if (n !== s.size || extra.length || launch !== id ||
        !new RegExp(`^p-${pid}-[0-9a-f]{32}$`).test(session)) throw Error('Wrong launch')
    return session
  } finally { fs.closeSync(fd) }
}

function current() {
  const pkg = atom.packages.getActivePackage('tidalcycles')
  const editor = pkg?.mainModule
  const exe = editor?.ghc?.interactivePath
  if (pkg?.metadata.version !== '4.3.0' || !exe || !path.isAbsolute(exe) ||
      !/^v1-[a-f0-9]{64}-\w{6}$/.test(path.basename(path.dirname(exe))) ||
      atom.config.get('tidalcycles.interpreter')!=='default' ||
      exe !== atom.config.get('tidalcycles.ghciPath')) return
  const child = editor.repl?.ghci?.process
  if (child?.pid && child.exitCode === null && child.signalCode === null && !child.killed)
    return {child,base:path.dirname(exe),boot:atom.config.get('tidalcycles.bootTidalPath')}
}

// Survive package unload, without mutating the editor or its child object.
const key = Symbol.for('tidal-timeline.conflicts.v1')
const conflicts = globalThis[key] || (globalThis[key] = new WeakSet())
class Association {
  constructor(service,report) {
    this.service = service
    this.report = report
    this.timer = setInterval(()=>this.tick(),200)
    this.dispatch = atom.commands.onDidDispatch(()=>this.tick())
    this.tick()
  }
  reset() {
    this.lease?.dispose()
    this.lease = this.launch = this.token = null
  }
  explicit(selection) {
    // Reserve the window as soon as the generated launcher starts, even
    // while identity verification is pending or the child is quarantined.
    if (current() || this.child || conflicts.has(selection?.child))
      throw Error('Automatic Timeline ownership is reserved')
    return this.service.select(selection)
  }
  conflict() {
    const child = current()?.child
    if (child) conflicts.add(child)
    this.reset()
    this.report('Conflict')
  }
  async tick() {
    if (!this.timer) return
    const target = current()
    const child = target?.child
    if (this.child !== child || this.boot !== target?.boot) {
      this.reset()
      if (child) this.service.clear()
      this.child = child
      this.boot = target?.boot
      this.attempts = 0
      this.misses = 0
      this.report(!child ? 'Offline' : conflicts.has(child) ? 'Conflict' : 'Connecting')
    }
    if (!child || conflicts.has(child) || this.pending) return
    try {
      if (!this.launch) {
        if (++this.attempts > 25) return this.report('Unverified')
        this.pending = true
        const launch = await identify(child,target.base)
        if (!launch || !this.timer || child !== current()?.child ||
            child !== this.child || conflicts.has(child) || target.boot!==current()?.boot) return
        require('./setup').verifyPair(target.base,target.boot)
        this.launch = launch
      }
      const session = selection(this.launch)
      this.misses = 0
      if (session === this.token) return
      this.lease?.dispose()
      const {root,pid} = this.launch
      this.lease = this.service.select({root,pid,session,child})
      this.token = session
      this.report('Connected')
    } catch {
      if (this.timer && this.child===child && !conflicts.has(child) &&
          (this.token || this.attempts>=25 || this.launch && ++this.misses>=25))
        this.report('Unverified')
      this.lease?.dispose()
      this.lease = this.token = null
    } finally { this.pending = false }
  }
  dispose() {
    clearInterval(this.timer)
    this.timer = null
    this.dispatch.dispose()
    this.reset()
  }
}
module.exports = {launcher,Association}
