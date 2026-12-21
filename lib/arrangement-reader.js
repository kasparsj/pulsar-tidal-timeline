'use strict'
const fs = require('fs')
const path = require('path')
const {performance} = require('perf_hooks')
const {randomUUID} = require('crypto')
const {TextDecoder} = require('util')
const ttl = 1000
const cap = 512000
const tuple = (v, n) => Array.isArray(v) && v.length === n
const label = v => typeof v === 'string' && v.length > 0 && v.length <= 256 && !/[\x00-\x1f]/.test(v)
const integer = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max
const midi = v => integer(v, 0, 127)
const steps = v => Array.isArray(v) && v.length <= 2048 && v.every(n => Number.isFinite(n) && n >= 0 && n < 1)
const check = ok => { if (!ok) throw Error('Invalid arrangement') }

function transport(frame) {
  const [,length,repeating] = frame[9]
  const [origin,width] = frame[11] || [0,length]
  const cycle = frame[2]
  return {local:repeating ? origin + ((cycle % width) + width) % width : cycle,
    min:origin,max:repeating ? origin+width-1 : length}
}

function decode(raw, token, now, provider) {
  check(typeof raw === 'string' && Buffer.byteLength(raw) <= cap)
  const frame = JSON.parse(raw)
  check(tuple(frame,12) && frame[10] === 1)
  const [session,stamp,cycle,controls,xy,rows,anchors,generation,runs,descriptor,,loop] = frame
  check(session === token && integer(stamp,1,now) && now-stamp < ttl &&
    Number.isFinite(cycle) && Math.abs(cycle) <= 1e9 && typeof xy === 'boolean' &&
    typeof generation === 'string' && generation.length <= 64 && /^(0|[1-9]\d*):(0|[1-9]\d*)$/.test(generation))
  check(tuple(descriptor,5))
  const [title,length,repeating,lanes,labels] = descriptor
  check(label(title) && integer(length,1,100000) && typeof repeating === 'boolean' &&
    Array.isArray(lanes) && integer(lanes.length,1,64) && lanes.every(label) &&
    Array.isArray(labels) && integer(labels.length,2,128) && labels.every(label) &&
    labels[0] === 'X' && labels[1] === 'Y' && tuple(controls,labels.length) && controls.every(midi))
  check(Array.isArray(anchors) && integer(anchors.length,1,1024) && anchors.every(a=>tuple(a,3) && label(a[0]) && midi(a[1]) && midi(a[2])) &&
    new Set(anchors.map(a=>a.slice(1).join(','))).size === anchors.length)
  check(loop === null || (repeating && tuple(loop,2) && integer(loop[0],0,length-1) && integer(loop[1],1,length-loop[0])))
  check(tuple(rows,lanes.length) && tuple(runs,lanes.length))
  const position = transport(frame)
  const index = n => integer(n,-1,anchors.length-1)
  let count = 0
  const grid = rows.map((row,i)=>{
    check(tuple(row,6))
    const [number,windows,written,played,anchor,status] = row
    check(number===i+1 && Array.isArray(windows) && Array.isArray(runs[i]) &&
      steps(written) && steps(played) && tuple(anchor,3) && index(anchor[0]) && index(anchor[1]) &&
      typeof anchor[2] === 'boolean' && ['score','off','override'].includes(status))
    let previous = 0, next = 0, scheduled = -1
    const spans = []
    for (const window of windows) {
      check(tuple(window,3))
      const [start,end,band] = window
      check(integer(start,previous,length-1) && integer(end,start+1,length) && label(band))
      previous = end
      let cursor = start
      while (cursor < end) {
        const run = runs[i][next++]
        check(tuple(run,3) && run[0] === cursor && integer(run[1],cursor+1,end) &&
          integer(run[2],0,anchors.length-1) && ++count <= 4096)
        const [a,b,k] = run
        if (a <= position.local && position.local < b) scheduled = k
        spans.push({start:a,end:b,band,phrase:anchors[k][0],kind:'unknown'})
        cursor = b
      }
    }
    check(next === runs[i].length && (loop === null || windows.some(([a,b])=>a===loop[0] && b===a+loop[1])))
    check(scheduled!==-1 || (!written.length && !played.length))
    check(status === 'off' ? anchor[0]===-1 && anchor[1]===-1 && !played.length :
      anchor[0]===scheduled && (scheduled===-1 ? anchor[1]===-1 : anchor[1]>=0 && (xy || anchor[1]===scheduled)))
    return {id:'d'+number,label:(status==='off'?'Off · ':status==='override'?'Edit set · ':'')+lanes[i],spans}
  })
  const defaultScore = {version:1,title,length,lanes:grid,cues:[]}
  const score = provider?.score ? provider.score(frame) : defaultScore
  validateScore(score,defaultScore)
  return {frame,score,position,structure:JSON.stringify([descriptor,anchors,runs,loop,rows.map(r=>[r[0],r[1],r[5]])])}
}

// Trusted provider may enrich the map, but the live run boundaries are fixed.
function validateScore(score, base) {
  check(score && score.version===1 && score.title===base.title && score.length===base.length &&
    tuple(score.lanes,base.lanes.length) && Array.isArray(score.cues) && score.cues.length<=128 &&
    (score.seconds===undefined || Number.isFinite(score.seconds) && score.seconds>0 && score.seconds<=3600) &&
    (score.revision===undefined || label(score.revision)))
  for (const [i,lane] of score.lanes.entries()) {
    const expected = base.lanes[i]
    check(lane && lane.id===expected.id && label(lane.label) && tuple(lane.spans,expected.spans.length))
    for (const [j,span] of lane.spans.entries()) {
      const expectedSpan = expected.spans[j]
      check(span && span.start===expectedSpan.start && span.end===expectedSpan.end &&
        span.band===expectedSpan.band && label(span.phrase) &&
        ['unknown','pattern','rest','section'].includes(span.kind) &&
        (span.kind!=='pattern' || label(span.id) && label(span.label)) &&
        (span.label===undefined || label(span.label)) &&
        (span.notation===undefined || label(span.notation)))
      if (span.source!==undefined) {
        const source = span.source
        check(source && label(source.file) && integer(source.line,1,1e9) && /^[a-f0-9]{64}$/.test(source.hash))
      }
    }
  }
  for (const cue of score.cues) check(cue && integer(cue.at,0,score.length) && label(cue.label))
}

function privateRoot(selection) {
  const {root,ino,dev} = selection
  const s = fs.lstatSync(root)
  check(s.isDirectory() && s.uid===process.getuid() && (s.mode&0o7777)===0o700 &&
    s.ino===ino && s.dev===dev && fs.realpathSync.native(root)===root)
}

function readSlot(root,name,maxBytes) {
  const fd = fs.openSync(path.join(root,name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
  try {
    const s = fs.fstatSync(fd)
    check(s.isFile() && s.uid===process.getuid() && s.nlink===1 && (s.mode&0o7777)===0o600 &&
      integer(s.size,1,maxBytes))
    const bytes = Buffer.alloc(s.size+1)
    const n = fs.readSync(fd,bytes,0,bytes.length,0)
    check(n===s.size)
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,n))
  } finally { fs.closeSync(fd) }
}

function authorized(selection) {
  privateRoot(selection)
  check(/^p-[1-9][0-9]*-[a-f0-9]{32}$/.test(selection.token) &&
    readSlot(selection.root,'selection',128)===path.basename(selection.root)+' '+selection.token &&
    /^[a-f0-9]{32}$/.test(readSlot(selection.root,'accepted',32)))
}

class Reader {
  constructor(getSelection,getProvider,onFrame) {
    this.getSelection=getSelection
    this.getProvider=getProvider
    this.onFrame=onFrame
    this.ready=false
    this.running=false
    this.busy=false
  }

  resume() {
    if (this.disposed || this.timer) return
    this.running=true
    this.refresh()
    this.timer=setInterval(()=>this.refresh(),100)
  }

  suspend() {
    this.running=false
    clearInterval(this.timer)
    this.timer=null
    this.withdraw()
  }

  dispose() {
    this.disposed=true
    this.suspend()
  }

  withdraw() {
    if (this.ready) {
      this.ready=false
      this.onFrame(null)
    }
  }

  checkFresh(stamp,deadline) {
    const wall=Date.now()
    if (wall < this.lastWall) {
      this.last=Math.max(this.last,this.lastWall)
      this.lastWall=wall
      throw Error('Arrangement clock changed')
    }
    this.lastWall=wall
    check(wall>=stamp && wall-stamp<ttl && performance.now()<deadline)
  }

  refresh() {
    if (!this.running || this.disposed) return
    try {
      const selection=this.getSelection()
      check(selection)
      if (!this.selection || selection.root!==this.selection.root || selection.token!==this.selection.token ||
          selection.ino!==this.selection.ino || selection.dev!==this.selection.dev) {
        this.withdraw()
        this.selection=selection
        this.last=0
        this.lastWall=0
        this.generation=null
        this.retiredEpochs=new Set()
      }
      const now=Date.now(), mono=performance.now()
      if (now < this.lastWall) {
        this.last=Math.max(this.last,this.lastWall)
        this.lastWall=now
        this.withdraw()
        return
      }
      this.lastWall=now
      authorized(selection)
      const raw=readSlot(selection.root,'arrangement.json',cap)
      privateRoot(selection)
      const {frame,score,position,structure}=decode(raw,selection.token,now,this.getProvider())
      const stamp=frame[1], generation=frame[7]
      const deadline=stamp===this.last ? this.deadline : mono+ttl-(now-stamp)
      this.checkFresh(stamp,deadline)
      if (stamp===this.last) {
        check(this.ready && raw===this.raw)
        // Provider source verification can change while the frame is unchanged.
        this.onFrame(frame,score,position)
        return
      }
      check(stamp>this.last && !this.retiredEpochs.has(generation.split(':')[0]))
      if (generation===this.generation) check(structure===this.structure)
      else if (this.generation!==null) {
        const [epoch,serial]=generation.split(':').map(BigInt)
        const [previousEpoch,previousSerial]=this.generation.split(':').map(BigInt)
        check(epoch!==previousEpoch || serial>previousSerial)
        if (epoch!==previousEpoch) this.retiredEpochs.add(String(previousEpoch))
        check(this.retiredEpochs.size<=4096)
      }
      this.last=stamp
      this.deadline=deadline
      this.raw=raw
      this.generation=generation
      this.structure=structure
      this.seekMin=position.min
      this.seekMax=position.max
      this.ready=true
      this.onFrame(frame,score,position)
    } catch { this.withdraw() }
  }

  send(values) {
    this.busy=false
    if (!this.running || !this.ready || this.disposed || !Array.isArray(values)) return false
    const selection=this.selection, generation=this.generation
    this.refresh()
    if (!this.running || !this.ready || this.disposed || this.selection!==selection || this.generation!==generation) return false
    if (!(values.length===0 || tuple(values,1) && integer(values[0],this.seekMin,this.seekMax) ||
        tuple(values,2) && values.every(midi))) return false
    try {
      authorized(this.selection)
      const temporary=path.join(selection.root,'arrangement-command-'+randomUUID())
      fs.writeFileSync(temporary,
        JSON.stringify([selection.token,generation,values]).replace(/^\[/,'(').replace(/\]$/,')'),
        {flag:'wx',mode:0o600})
      try {
        authorized(selection)
        this.checkFresh(this.last,this.deadline)
        try {
          fs.linkSync(temporary,path.join(selection.root,'arrangement-command'))
        } catch (error) {
          this.busy=error.code==='EEXIST'
          if (this.busy) return false
          throw error
        }
      } finally {
        privateRoot(selection)
        fs.unlinkSync(temporary)
      }
      return true
    } catch { this.busy=false; this.withdraw(); return false }
  }
}
module.exports={Reader,decode,transport}
