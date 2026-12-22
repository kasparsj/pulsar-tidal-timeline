'use strict'
const fs = require('fs')
const os = require('os')
const path = require('path')
const {createHash} = require('crypto')
const {spawn, execFileSync} = require('child_process')
const {TextDecoder} = require('util')
const {sourceRow} = require('./arrangement')
const {merge,changesFor,editedAfterSubmission,EvalObserver} = require('./submissions')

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

class SourceError extends Error {}

function decode(bytes, request) {
  const result = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes))
  if (typeof result?.error==='string' && result.error && Object.keys(result).length===1)
    throw new SourceError(result.error)
  if (!result || result.start !== request.start || result.cycles !== request.cycles ||
      !result.tracks || Array.isArray(result.tracks) || typeof result.tracks !== 'object' ||
      !Object.entries(result.tracks).every(([lane, events]) =>
        /^d([1-9]|1[0-6])$/.test(lane) && Array.isArray(events)))
    throw Error('Invalid arrangement result')
  if (result.cues !== undefined && (!Array.isArray(result.cues) ||
      !result.cues.every(cue => cue && Number.isSafeInteger(cue.cycle) &&
        cue.cycle >= request.start && cue.cycle <= request.start+request.cycles &&
        ['once','stop','replace'].includes(cue.action) &&
        (cue.action==='once' || /^d([1-9]|1[0-6])$/.test(cue.lane)) &&
        (cue.events===undefined || Array.isArray(cue.events)))))
    throw Error('Invalid arrangement cues')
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
  constructor(host, {launch = spawn, home = os.homedir(),
    pins = require('../arrangement/helpers.json'), onStateChange = () => {}} = {}) {
    this.host = host
    this.onStateChange = onStateChange
    this.launch = launch
    this.home = home
    this.pins = pins
    this.state = Object.freeze({status:'idle'})
    this.editors = new Map()
    this.pending = []
    this.refreshErrors=new Map()
    this.revision=0
    this.evalObserver = new EvalObserver(host, batch => this.submit(batch), () => this.sessionChanged(), error=>this.observationFailed(error))
    this.subscriptions = [
      host.workspace.onDidChangeActiveTextEditor(() => this.revalidate()),
      host.workspace.observeTextEditors(editor => this.observe(editor)),
      host.config.onDidChange('tidal-timeline.arrangementStart', () => this.revalidate()),
      host.config.onDidChange('tidal-timeline.arrangementCycles', () => this.revalidate())
    ]
    for (const event of ['onDidActivatePackage','onDidDeactivatePackage']) {
      if(host.packages?.[event])
        this.subscriptions.push(host.packages[event](() => this.revalidate()))
    }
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

  snapshot(composition = !!this.current?.request.scores) {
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
    const readSource = file => {
      const buffers = open(file)
      if (buffers.length > 1 && buffers.some(item => item.getText() !== buffers[0].getText()))
        throw Error(file===setupPath?'Conflicting setup buffers':'Conflicting score buffers: ' + path.basename(file))
      return buffers.length ? boundedText(buffers[0].getText(), file) : readBounded(file)
    }
    const setup = readSource(setupPath)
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
    if (composition) {
      if (!/^0[1-4]\.tidal$/.test(path.basename(score)))
        throw Error('Open a 01–04.tidal composition score')
      request.scores = [1,2,3,4].map(number =>
        readSource(path.join(path.dirname(score), '0'+number+'.tidal')))
    }
    const payload = JSON.stringify(request)
    // The active numbered tab is not part of the four-score render identity.
    const identity = composition ? [path.dirname(score),setup,start,cycles,request.scores] : [score,payload]
    return {key:hash(JSON.stringify(identity)), score, editor, request, payload}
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
          if(this.displayed){
            this.pending=[]
            this.refresh=null
            this.rendered=this.displayed
            this.current=this.displayed.snapshot
            this.updateRendered(this.snapshot(),{error:worker.stopError,restored:true})
          }else{
            this.invalidate('error',worker.stopError)
          }
        }
      }, 2000)
      worker.child.kill('SIGTERM')
      worker.child.stdin.end()
    }
  }

  invalidate(status, error, composition = this.current?.request.scores) {
    this.current = null
    this.rendered = null
    this.displayed = null
    this.refresh = null
    this.pending = []
    this.refreshErrors.clear()
    this.session = null
    this.stopWorker()
    this.setState(status, {error, composition:!!composition})
  }

  // An offline preload can acquire its first Clock before its first Eval.
  bindSession(session) {
    if(this.current && !this.session)this.session=session
  }

  sessionChanged() {
    if(this.current && this.session)
      this.invalidate('stale','Tidal session changed; preload again')
  }

  renderedState(snapshot) {
    const {result,snapshot:displayed} = this.displayed
    if (displayed.request.scores) return {status:'loaded',result,composition:true,edited:Object.freeze([])}
    const compare = displayed.batch ? editedAfterSubmission : editedLanes
    const edited = compare(displayed.request.source,snapshot.request.source,Object.keys(result.tracks))
    const same = displayed.batch ? !edited.length : snapshot.request.source===displayed.request.source
    return {status:same?'loaded':'edited', result, edited:Object.freeze(edited)}
  }

  updateRendered(snapshot, extra = {}) {
    const {status,...fields}=this.renderedState(snapshot)
    this.setState(status,{...fields,...extra})
  }

  revalidate() {
    if (this.disposed) return
    this.evalObserver.connect()
    if (!this.current) return
    try {
      const session=this.evalObserver.repl?.ghci
      if(this.session && (session!==this.session ||
          session.process?.killed || session.process?.exitCode!=null ||
          session.process?.signalCode!=null)) {
        this.sessionChanged()
        return
      }
      const snapshot = this.snapshot()
      const original = this.current
      if ((!original.request.scores && (snapshot.editor!==original.editor || snapshot.score!==original.score)) ||
          snapshot.request.setup!==original.request.setup ||
          snapshot.request.start!==original.request.start ||
          snapshot.request.cycles!==original.request.cycles ||
          (original.request.scores && snapshot.key!==original.key) ||
          (!this.rendered && snapshot.key!==original.key)){
        this.invalidate('stale','Arrangement inputs changed')
        return
      }
      if(!this.rendered)return
      const {status,...fields}=this.renderedState(snapshot)
      if(this.state.status!==status || this.state.result!==fields.result ||
          fields.edited.join(',')!==(this.state.edited||[]).join(','))
        this.setState(status,{...fields,refreshing:!!this.refresh||!!this.pending.length,error:this.state.error,restored:true})
    } catch (error) {
      this.invalidate('stale',error.message)
    }
  }

  submit(batch) {
    this.revalidate()
    if(!this.rendered || !batch.session)return
    const combined=!!this.current.request.scores
    if(batch.editor!==(combined?this.host.workspace.getActiveTextEditor():this.current.editor))return
    if(this.session && this.session!==batch.session){this.sessionChanged();return}
    this.session=batch.session
    if(combined){
      this.setState('loaded',{result:this.rendered.result,composition:true,submitted:true,restored:true})
      return
    }
    for(const submission of batch.submissions){
      const sequence=++this.revision
      let updates
      try{
        updates=changesFor(boundedText(submission.expression,'Eval'), batch.source, submission.range)
      }catch(error){
        this.refreshErrors.set(null,{sequence,message:error.message})
        continue
      }
      if(updates.size)this.pending.push({
        submission,updates,sequence,revision:hash(batch.source)
      })
    }
    this.updateRendered(this.snapshot(),{
      error:this.refreshError(),
      refreshing:!!this.refresh||!!this.pending.length,
      restored:true
    })
    this.startPending()
  }

  observationFailed(error){
    if(!this.displayed)return
    this.refreshErrors.set(null,{sequence:++this.revision,message:'Eval observation failed: '+error.message})
    // Keep the existing immutable display even if reading the editor failed.
    this.setState(this.state.status,{...this.state,error:this.refreshError()})
  }

  refreshError(){
    return [...new Set([...this.refreshErrors.values()].map(item=>item.message))].join('; ') || undefined
  }

  recordRefresh(batch,error){
    for(const key of [null,...batch.updates.keys()]){
      if(this.refreshErrors.get(key)?.sequence>batch.sequence)continue
      if(error && key!==null)this.refreshErrors.set(key,{sequence:batch.sequence,message:error})
      else if(!error)this.refreshErrors.delete(key)
    }
  }

  finishRefresh(error) {
    this.recordRefresh(this.refresh.batch,error)
    this.refresh=null
    if(!this.rendered)return
    if(this.pending.length){
      this.startPending()
      if(this.refresh)return
    }
    this.displayed=this.rendered
    this.updateRendered(this.snapshot(),{error:this.refreshError(),refreshing:false,restored:true})
  }

  nextRefresh() {
    while(this.pending.length){
      const batch=this.pending.shift()
      const base=this.rendered.snapshot
      let source=base.request.source
      try {
        source=merge(source,batch.updates)
        boundedText(source,'submitted score')
      }catch(error){
        this.recordRefresh(batch,error.message)
        this.updateRendered(this.snapshot(),{error:this.refreshError(),restored:true})
        continue
      }
      if(source===base.request.source){
        this.recordRefresh(batch)
        if(this.state.error)this.updateRendered(this.snapshot(),{error:this.refreshError(),restored:true})
        continue
      }
      const request={...base.request,source}
      const payload=JSON.stringify(request)
      this.refresh={...base,request,payload,key:hash(JSON.stringify([base.score,payload])),batch}
      this.updateRendered(this.snapshot(),{error:this.refreshError(),refreshing:true,restored:true})
      return this.refresh
    }
    return null
  }

  getArrangement() {
    this.revalidate()
    return this.state
  }

  preload(composition = false) {
    if (this.disposed) return
    this.revalidate()
    let snapshot
    if (this.worker?.stopError) return
    try { snapshot = this.snapshot(composition) }
    catch (error) {
      this.invalidate('error',error.message,composition)
      return
    }
    if (!this.refresh && !this.state.error && (composition || this.current?.editor === snapshot.editor) && this.current?.key === snapshot.key) {
      if (this.state.status === 'loaded' || this.state.status === 'edited') {
        this.setState('loaded',{result:this.state.result,reused:true,composition:!!snapshot.request.scores})
      }
      return
    }
    this.stopWorker()
    this.pending=[]
    this.refreshErrors.clear()
    this.refresh=null
    this.rendered=null
    this.displayed=null
    this.evalObserver.connect()
    const session=this.evalObserver.repl?.ghci
    this.session = session && !session.process?.killed &&
      session.process?.exitCode==null && session.process?.signalCode==null ? session : null
    this.current = snapshot
    this.setState('loading',{composition})
    this.startPending()
  }

  startPending() {
    if(this.disposed || this.worker?.snapshot || this.worker?.stopped || !this.current)return
    const snapshot = this.state.status==='loading'?this.current:this.nextRefresh()
    if(!snapshot){
      if(this.displayed&&this.state.refreshing)this.updateRendered(this.snapshot(),{error:this.refreshError(),refreshing:false,restored:true})
      return
    }
    const refresh=!!this.refresh
    try {
      const worker=this.worker || this.launchWorker()
      worker.snapshot=snapshot
      worker.refresh=refresh
      worker.timer=setTimeout(()=>worker.fail('Arrangement renderer deadline exceeded'),35000)
      worker.child.stdin.write(snapshot.payload+'\n')
    } catch (error) {
      if(this.worker)return this.worker.fail(error.message)
      if(refresh)this.finishRefresh(error.message)
      else this.invalidate('error',error.message)
    }
  }

  launchWorker() {
    let child, temp
    try {
      temp = fs.mkdtempSync(path.join(os.tmpdir(),'preload-'))
      child = this.launch('python3',['-I','-S','-B',script],{
        stdio:['pipe','pipe','pipe'], cwd:path.dirname(script), env:{...process.env,TMPDIR:temp}
      })
    } catch (error) {
      if (temp) fs.rmdirSync(temp)
      throw error
    }
    const worker=this.worker={child,chunks:[],size:0}
    const errors=[]
    let errorSize=0
    worker.fail=message=>{
      worker.failure ||= message
      if(this.worker===worker)this.stopWorker()
    }
    child.stdout.on('data',chunk=>{
      if(worker.stopped)return
      worker.size+=chunk.length
      if(worker.size>outputLimit)return worker.fail('Arrangement output exceeds limit')
      const newline=chunk.indexOf(10)
      if(!worker.snapshot || (newline!==-1 && newline!==chunk.length-1))
        return worker.fail('Unexpected renderer response')
      worker.chunks.push(chunk)
      if(newline===-1)return
      const bytes=Buffer.concat(worker.chunks)
      worker.chunks=[]
      worker.size=0
      this.completeRequest(worker,bytes)
    })
    child.stderr.on('data',chunk=>{
      const remaining=errorLimit-errorSize
      if(remaining>0){
        errors.push(chunk.subarray(0,remaining))
        errorSize+=Math.min(chunk.length,remaining)
      }
    })
    child.on('error',error=>worker.fail(error.message))
    child.stdin.on('error',error=>worker.fail(error.message))
    child.once('close',(code,signal)=>{
      clearTimeout(worker.grace)
      try { fs.rmSync(temp,{recursive:true,force:true}) }
      catch (error) { worker.failure=error.message }
      if(this.worker!==worker)return
      this.worker=null
      if(worker.snapshot){
        worker.failure ||= Buffer.concat(errors).toString('utf8').trim() ||
          'Arrangement renderer exited (' + (signal || code) + ')'
        this.completeRequest(worker)
      }else this.startPending()
    })
    return worker
  }

  completeRequest(worker,bytes) {
    clearTimeout(worker.timer)
    const {snapshot,refresh}=worker
    worker.snapshot=null
    if(this.disposed)return
    const relevant=()=>refresh?this.refresh===snapshot:this.current===snapshot
    if(relevant())this.revalidate()
    if(relevant()){
      try {
        if(worker.failure)throw Error(worker.failure)
        let result=decode(bytes,snapshot.request)
        if(refresh){
          const prior=this.rendered.result.tracks
          const tracks=Object.fromEntries(Object.entries(result.tracks).map(([lane,events])=>
            [lane,JSON.stringify(events)===JSON.stringify(prior[lane])?prior[lane]:events]))
          result=Object.freeze({...result,tracks:Object.freeze(tracks)})
          this.rendered={result,snapshot}
          this.current=snapshot
          this.finishRefresh()
        }else{
          this.rendered=this.displayed={result,snapshot}
          this.setState('loaded',{result,reused:false,composition:!!snapshot.request.scores})
        }
      } catch (error) {
        if(refresh){
          // A source rejection leaves the interpreter usable. A broken frame
          // must never serve the next queued submission.
          if(!(error instanceof SourceError) && this.worker===worker){
            worker.snapshot=snapshot
            return worker.fail(error.message)
          }
          this.finishRefresh(error.message)
        }else this.invalidate('error',error.message)
      }
    }
    this.startPending()
  }

  cancel() {
    if(this.refresh||this.pending.length){
      this.rendered=this.displayed
      this.current=this.displayed.snapshot
      this.refresh=null
      this.pending=[]
      this.refreshErrors.clear()
      this.refreshErrors.set(null,{sequence:++this.revision,message:'Arrangement refresh cancelled'})
      this.stopWorker()
      this.updateRendered(this.snapshot(),{error:this.refreshError(),restored:true})
    }else if (this.state.status === 'loading') {
      this.invalidate('cancelled')
    }
  }

  dispose() {
    this.disposed = true
    this.evalObserver.dispose()
    this.invalidate('idle')
    for (const subscription of this.subscriptions) subscription.dispose()
    for (const subscriptions of this.editors.values())
      for (const subscription of subscriptions) subscription.dispose()
    this.editors.clear()
  }
}

module.exports = Preload
