'use strict'
const fs = require('fs')
const os = require('os')
const path = require('path')
const {createHash} = require('crypto')
const {spawn, execFileSync} = require('child_process')
const {TextDecoder} = require('util')
const {sourceRow} = require('./arrangement')

const inputLimit = 256 * 1024
// The JSON envelope expands the renderer's bounded raw worker output.
const outputLimit = 32 * 1024 * 1024
const errorLimit = 16 * 1024
const script = path.join(__dirname, '../arrangement/preload.py')
const hash = text => createHash('sha256').update(text).digest('hex')

function boundedText(value, label) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > inputLimit ||
      Buffer.from(value).toString('utf8') !== value)
    throw Error('Invalid or oversized UTF-8 source: ' + label)
  return value
}

function readBounded(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size > inputLimit)
      throw Error('Expected bounded regular source: ' + file)
    const bytes = Buffer.alloc(inputLimit + 1)
    let size = 0
    while (size < bytes.length) {
      const n = fs.readSync(fd, bytes, size, bytes.length - size, null)
      if (!n) break
      size += n
    }
    if (size > inputLimit) throw Error('Source too large: ' + file)
    return new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes.subarray(0,size))
  } finally { fs.closeSync(fd) }
}

function fileIdentity(file) {
  if (!file || !path.isAbsolute(file)) return
  const info = fs.statSync(file, {bigint:true, throwIfNoEntry:false})
  if (info) return `${info.dev}:${info.ino}`
}

function immutable(value) {
  if (typeof value === 'number' && (!Number.isFinite(value) ||
      (Number.isInteger(value) && !Number.isSafeInteger(value))))
    throw Error('Renderer number exceeds JavaScript precision')
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) immutable(child)
    Object.freeze(value)
  }
  return value
}

// A simple one-line lane replacement has a definite source location.
// Everything outside that subset (including shared definitions, structural
// edits, comments and multiline expressions) may affect any lane.
function editedLanes(before, after, lanes) {
  const oldLines = before.split('\n'), newLines = after.split('\n')
  if (oldLines.length !== newLines.length) return lanes
  const simple = /^( *)(d(?:[1-9]|1[0-6])) +(?:\$ +)?[A-Za-z][A-Za-z0-9_]*(?: +(?:[A-Za-z0-9_.]+|"[^"\\\r\n]*"|#))* *\r?$/
  const edited = new Set()
  for (let row = 0; row < oldLines.length; row++) {
    if (oldLines[row] === newLines[row]) continue
    const old = simple.exec(oldLines[row]), next = simple.exec(newLines[row])
    if (!old || !next || old[1] !== next[1] || old[2] !== next[2] ||
        !lanes.includes(old[2]) || sourceRow(before,old[2]) !== row ||
        sourceRow(after,old[2]) !== row) return lanes
    edited.add(old[2])
  }
  return [...edited]
}

function decode(bytes, request) {
  const result = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes))
  if (!result || result.start !== request.start || result.cycles !== request.cycles ||
      !result.tracks || Array.isArray(result.tracks) || typeof result.tracks !== 'object' ||
      !Object.entries(result.tracks).every(([lane, events]) =>
        /^d([1-9]|1[0-6])$/.test(lane) && Array.isArray(events)))
    throw Error('Invalid arrangement result')
  return immutable(result)
}

// Phase 1 starts GHCi in its own session. Freeze the supervisor before
// checking its direct children so it cannot start another worker mid-stop.
function forceStop(child) {
  if (child.exitCode != null || child.signalCode != null) return
  if (!child.pid || !child.kill('SIGSTOP')) return
  try {
    const rows = execFileSync('/bin/ps',['-axo','pid=,ppid=,pgid=,stat='],
      {encoding:'utf8',timeout:1000,maxBuffer:1024*1024})
      .trim().split('\n').map(line => line.trim().split(/\s+/))
    const parent = rows.find(([pid]) => Number(pid) === child.pid)
    if (!parent || Number(parent[1]) !== process.pid || !parent[3].includes('T'))
      throw Error('Could not confirm stopped renderer')
    for (const [pid,ppid,group,status] of rows) {
      if (Number(ppid) !== child.pid || Number(pid) <= 1 || status.includes('Z')) continue
      try {
        process.kill(pid === group ? -Number(pid) : Number(pid),'SIGKILL')
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
    child.kill('SIGKILL')
  } finally {
    if (child.signalCode == null && child.exitCode == null) child.kill('SIGCONT')
  }
}

class Preload {
  constructor(host, notify, {launch = spawn, home = os.homedir(),
    pins = require('../arrangement/helpers.json'), onStateChange = () => {}} = {}) {
    this.host = host
    this.notify = notify
    this.onStateChange = onStateChange
    this.launch = launch
    this.home = home
    this.pins = pins
    this.state = Object.freeze({status:'idle'})
    this.editors = new Map()
    this.subscriptions = [
      host.workspace.onDidChangeActiveTextEditor(() => this.revalidate()),
      host.workspace.observeTextEditors(editor => this.observe(editor)),
      host.config.onDidChange('tidal-timeline.arrangementStart', () => this.revalidate()),
      host.config.onDidChange('tidal-timeline.arrangementCycles', () => this.revalidate())
    ]
  }

  observe(editor) {
    const subscriptions = [
      editor.onDidChange(() => this.revalidate()),
      editor.onDidChangePath(() => this.revalidate()),
      editor.onDidDestroy(() => {
        for (const subscription of subscriptions) subscription.dispose()
        this.editors.delete(editor)
        this.revalidate()
      })
    ]
    this.editors.set(editor, subscriptions)
    this.revalidate()
  }

  snapshot() {
    const {workspace, config} = this.host
    const editor = workspace.getActiveTextEditor()
    const score = editor?.getPath()
    if (!this.editors.has(editor) || !score || !path.isAbsolute(score) || path.extname(score) !== '.tidal')
      throw Error('Open a named .tidal score in the active editor')
    if (path.basename(score) === '00-setup.tidal') throw Error('Open the score rather than its setup')
    const source = boundedText(editor.getText(), score)
    const setupPath = path.join(path.dirname(score), '00-setup.tidal')
    const editors = workspace.getTextEditors().map(item => ({
      item, identity:fileIdentity(item.getPath())
    }))
    const open = file => {
      const identity = fileIdentity(file)
      return editors.filter(entry => entry.item.getPath() === file ||
        (identity && identity === entry.identity)).map(entry => entry.item)
    }
    const setupEditors = open(setupPath)
    if (setupEditors.length > 1 && setupEditors.some(item => item.getText() !== setupEditors[0].getText()))
      throw Error('Conflicting setup buffers')
    const setup = setupEditors.length ? boundedText(setupEditors[0].getText(), setupPath) : readBounded(setupPath)
    const start = config.get('tidal-timeline.arrangementStart')
    const cycles = config.get('tidal-timeline.arrangementCycles')
    if (!Number.isSafeInteger(start) || start < 0 || start > 1000000000 ||
        !Number.isSafeInteger(cycles) || cycles < 1 || cycles > 4096)
      throw Error('Invalid arrangement range (start 0–1000000000, cycles 1–4096)')
    for (const [relative, expected] of Object.entries(this.pins)) {
      const file = path.join(this.home, relative)
      if (hash(readBounded(file)) !== expected ||
          open(file).some(item => hash(boundedText(item.getText(), file)) !== expected))
        throw Error('Unsupported helper revision: ' + relative)
    }
    const request = {source,setup,start,cycles}
    const payload = JSON.stringify(request)
    return {key:hash(JSON.stringify([score,payload])), score, editor, request, payload}
  }

  setState(status, fields = {}) {
    this.state = Object.freeze({status, ...fields})
    this.onStateChange(this.state)
  }

  stopWorker() {
    const worker = this.worker
    if (worker && !worker.stopped) {
      worker.stopped = true
      worker.grace = setTimeout(() => {
        if (this.worker !== worker) return
        worker.stopError = 'Renderer did not stop after cancellation'
        try { forceStop(worker.child) }
        catch (error) { worker.stopError += ': ' + error.message }
        if (!this.disposed) {
          this.invalidate('error',worker.stopError)
          this.notify(this.state)
        }
      }, 2000)
      worker.child.kill('SIGTERM')
    }
  }

  invalidate(status, error) {
    this.current = null
    this.stopWorker()
    this.setState(status, error ? {error} : {})
  }

  revalidate() {
    if (!this.current || this.disposed) return
    try {
      const snapshot = this.snapshot()
      const original = this.current
      if (snapshot.editor === original.editor && snapshot.key === original.key) {
        if (this.state.status === 'edited')
          this.setState('loaded',{result:this.state.result,reused:true,restored:true})
        return
      }
      if (this.state.result && snapshot.editor === original.editor &&
          snapshot.score === original.score && snapshot.request.setup === original.request.setup &&
          snapshot.request.start === original.request.start && snapshot.request.cycles === original.request.cycles) {
        const edited = editedLanes(original.request.source,snapshot.request.source,Object.keys(this.state.result.tracks))
        if (this.state.status !== 'edited' || edited.join(',') !== this.state.edited.join(','))
          this.setState('edited',{result:this.state.result,edited:Object.freeze(edited)})
        return
      }
      this.invalidate('stale','Arrangement inputs changed')
    } catch (error) {
      this.invalidate('stale',error.message)
    }
  }

  getArrangement() {
    this.revalidate()
    return this.state
  }

  preload() {
    if (this.disposed) return
    let snapshot
    if (this.worker?.stopError) {
      this.notify(this.state)
      return
    }
    try { snapshot = this.snapshot() }
    catch (error) {
      this.invalidate('error',error.message)
      this.notify(this.state)
      return
    }
    if (this.current?.editor === snapshot.editor && this.current?.key === snapshot.key) {
      if (this.state.status === 'loaded' || this.state.status === 'edited') {
        this.setState('loaded',{result:this.state.result,reused:true})
        this.notify(this.state)
      }
      return
    }
    this.stopWorker()
    this.current = snapshot
    this.setState('loading')
    this.startPending()
  }

  startPending() {
    const snapshot = this.current
    if (this.disposed || this.worker || !snapshot || this.state.status !== 'loading') return
    let child, temp
    try {
      temp = fs.mkdtempSync(path.join(os.tmpdir(),'preload-'))
      child = this.launch('python3',['-I','-S','-B',script],{
        stdio:['pipe','pipe','pipe'], cwd:path.dirname(script), env:{...process.env,TMPDIR:temp}
      })
    } catch (error) {
      if (temp) fs.rmdirSync(temp)
      this.invalidate('error',error.message)
      this.notify(this.state)
      return
    }
    const worker = this.worker = {child, snapshot, stopped:false}
    const chunks = [], errors = []
    let size = 0, errorSize = 0, failure
    const fail = message => {
      failure ||= message
      if (this.worker === worker) this.stopWorker()
    }
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size > outputLimit) fail('Arrangement output exceeds limit')
      else chunks.push(chunk)
    })
    child.stderr.on('data', chunk => {
      const remaining = errorLimit - errorSize
      if (remaining > 0) {
        errors.push(chunk.subarray(0, remaining))
        errorSize += Math.min(chunk.length, remaining)
      }
    })
    child.on('error', error => fail(error.message))
    child.stdin.on('error', error => fail(error.message))
    const timer = setTimeout(() => fail('Arrangement renderer deadline exceeded'), 35000)
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      clearTimeout(worker.grace)
      try { fs.rmSync(temp,{recursive:true,force:true}) }
      catch (error) { failure = error.message }
      if (this.worker !== worker) return
      this.worker = null
      if (this.disposed) return
      if (this.current === snapshot) {
        this.revalidate()
        if (this.current === snapshot) {
          try {
            if (failure || code !== 0 || signal)
              throw Error(Buffer.concat(errors).toString('utf8').trim() || failure ||
                'Arrangement renderer exited (' + (signal || code) + ')')
            this.setState('loaded',{result:decode(Buffer.concat(chunks),snapshot.request),reused:false})
          } catch (error) {
            this.current = null
            this.setState('error',{error:error.message})
          }
          this.notify(this.state)
        }
      }
      this.startPending()
    })
    child.stdin.end(snapshot.payload)
  }

  cancel() {
    if (this.state.status === 'loading') {
      this.invalidate('cancelled')
      this.notify(this.state)
    }
  }

  dispose() {
    this.disposed = true
    this.invalidate('idle')
    for (const subscription of this.subscriptions) subscription.dispose()
    for (const subscriptions of this.editors.values())
      for (const subscription of subscriptions) subscription.dispose()
    this.editors.clear()
  }
}

module.exports = Preload
