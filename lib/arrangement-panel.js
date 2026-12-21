'use strict'

const {Reader} = require('./arrangement-reader')
const colors = ['#79d4b1', '#84bff3', '#b9a3fa', '#f5a8bc', '#f1c179', '#bace77']
const clamp = (n, min, max) => Math.min(max, Math.max(min, n))
const pct = n => (n * 100) + '%'
const dragRetryMs = 100
const dragMaxAge = 500

function add(parent, tag, className = '', label = '') {
  const el = document.createElement(tag)
  el.className = className
  el.textContent = label
  parent.appendChild(el)
  return el
}

function button(parent, label, action) {
  const el = add(parent, 'button', 'btn btn-sm', label)
  el.type = 'button'
  el.onclick = action
  return el
}

class Arrangement {
  constructor(parent, send, source, state = {}) {
    this.element = add(parent, 'section', 'ar-score')
    this.element.hidden = true
    this.send = send
    this.openSource = source
    this.closeSource = () => {}
    this.follow = true
    this.cycle = 0
    this.height = Number.isFinite(state.height) ? clamp(state.height, 55, 500) : 180
    const heading = add(this.element, 'div', 'ar-heading')
    this.title = add(heading, 'strong')
    this.live = add(heading, 'span', 'ar-live')
    const tools = add(this.element, 'div', 'ar-tools')
    button(tools, 'Fit tracks', () => {
      this.height = clamp(this.lanes.length * 24 + 24, 55, Math.min(500, window.innerHeight * .42))
      this.size()
    })
    button(tools, 'Full', () => this.setRange(0, this.score.length))
    this.detailZoom = button(tools, 'Zoom selection', () => {
      const span = this.selectedSpan()
      if (span) this.setRange(span.start, span.end)
      else this.zoom(.5)
    })
    button(tools, '−', () => this.zoom(2))
    button(tools, '+', () => this.zoom(.5))
    button(tools, '←', () => this.pan(-.5))
    button(tools, '→', () => this.pan(.5))
    this.followButton = button(tools, 'Follow', () => {
      this.follow = !this.follow
      this.update(this.cycle)
    })
    const resize = add(tools,'label','ar-size-label','Grid height')
    this.sizeInput = add(resize,'input','ar-size')
    this.sizeInput.type = 'range'
    this.sizeInput.min = '55'
    this.sizeInput.max = '500'
    this.sizeInput.value = String(this.height)
    this.sizeInput.oninput = () => {
      this.height = Number(this.sizeInput.value)
      this.size()
    }
    this.range = add(tools, 'span', 'ar-range')
    this.scroll = add(this.element, 'div', 'ar-scroll')
    this.size()
    this.scroll.tabIndex = 0
    this.scroll.setAttribute('aria-label', 'Arrangement grid')
    this.scroll.addEventListener('keydown', event => this.key(event))
    const ruler = add(this.scroll, 'div', 'ar-ruler')
    add(ruler, 'span', '', 'Cycle')
    this.axis = add(ruler, 'div', 'ar-axis')
    this.rows = add(this.scroll, 'div', 'ar-rows')
    this.cues = add(this.scroll, 'div', 'ar-cues')
    const foot = add(this.element, 'div', 'ar-footer')
    this.detail = add(foot, 'span', 'ar-selection')
    this.occurrences = add(foot, 'div', 'ar-occurrences')
    button(foot, 'Previous', () => this.step(-1))
    button(foot, 'Next', () => this.step(1))
    this.sourceButton = button(foot, 'Source', () => {
      const source = this.selectedSpan()?.source
      if (source) this.openSource(source)
    })
    this.seekButton = button(foot, 'Seek', () => {
      if (!this.seekButton.disabled) this.send([this.selection.cycle])
    })
    this.lanes = []
  }

  size() {
    this.scroll.style.maxHeight = Math.min(this.height, Math.max(55, window.innerHeight * .38)) + 'px'
    this.sizeInput.value = String(this.height)
  }

  setScore(score) {
    const old = this.score
    this.score = score
    this.element.hidden = !score
    if (!score) {
      this.selection = null
      this.rows.replaceChildren()
      this.lanes = []
      return
    }
    const focused = this.scroll.contains(document.activeElement)
    if (!old || old.length !== score.length || old.title !== score.title) {
      this.start = 0
      this.end = score.length
      this.selection = {id:score.lanes[0].id, cycle:0}
    } else if (!score.lanes.some(lane => lane.id === this.selection?.id)) {
      this.selection = {id:score.lanes[0].id, cycle:0}
    }
    if(this.selection?.cue && !score.cues.some(cue=>cue.at===this.selection.cycle))
      this.selection = {id:this.selection.id,cycle:this.selection.cycle}
    this.title.textContent = score.title + (score.revision ? ' · Written score ' + score.revision : '')
    this.lanes = score.lanes
    this.rows.replaceChildren()
    const bands = [...new Set(score.lanes.flatMap(lane => lane.spans.map(span => span.band)))]
    this.elements = score.lanes.map(lane => {
      const row = add(this.rows, 'div', 'ar-lane')
      add(row, 'span', 'ar-label', lane.label)
      const track = add(row, 'div', 'ar-track')
      const blocks = lane.spans.map(span => {
        const el = button(track, span.label ? span.phrase + ' · ' + span.label : span.phrase,
          () => this.select(lane.id, span.start, true))
        el.className = 'ar-span ar-' + span.kind
        el.dataset.start = String(span.start)
        el.title = [span.band,span.phrase,span.notation || span.label,span.start + '–' + span.end].filter(Boolean).join(' · ')
        el.style.setProperty('--tone', colors[bands.indexOf(span.band)%colors.length])
        el.tabIndex = -1
        return el
      })
      const cursor = add(track, 'div', 'ar-cursor')
      return {blocks, cursor}
    })
    this.cues.replaceChildren()
    this.cueMarkers = score.cues.map(cue => {
      const el = button(this.cues,cue.at+' · '+cue.label,()=>{
        this.selection = {id:this.selection?.id || this.lanes[0].id,cycle:cue.at,cue:true}
        this.follow = false
        this.closeSource()
        this.paint()
        el.focus({preventScroll:true})
      })
      el.title = cue.label + ' · ' + cue.at
      return el
    })
    this.cues.hidden = !score.cues.length
    this.paint()
    if (focused && this.selection) this.select(this.selection.id,this.selection.cycle,true)
  }

  setRange(start,end) {
    if (!this.score) return
    const width = clamp(end-start,1,this.score.length)
    this.start = clamp(start,0,this.score.length-width)
    this.end = this.start+width
    this.paint()
  }

  zoom(factor) {
    const width = clamp((this.end-this.start)*factor,1,this.score.length)
    const center = this.selection?.cycle ?? this.cycle
    this.setRange(center-width/2,center+width/2)
  }

  pan(fraction) {
    this.follow = false
    const delta = (this.end-this.start)*fraction
    this.setRange(this.start+delta,this.end+delta)
  }

  selectedSpan() {
    const lane = this.lanes.find(lane => lane.id===this.selection?.id)
    return this.selection?.cue ? undefined :
      lane?.spans.find(span => span.start<=this.selection.cycle && this.selection.cycle<span.end)
  }

  select(id, cycle, focus = false) {
    if (!this.score || !this.lanes.some(lane => lane.id===id)) return
    this.closeSource()
    this.selection = {id, cycle:clamp(cycle,0,this.score.length)}
    this.follow = false
    const width = this.end-this.start
    if (cycle<this.start || cycle>=this.end && this.end!==this.score.length)
      this.setRange(cycle-width/2,cycle+width/2)
    else this.paint()
    if (focus) {
      const laneIndex = this.lanes.findIndex(lane => lane.id===id)
      const blockIndex = this.lanes[laneIndex].spans.indexOf(this.selectedSpan())
      const target = this.elements[laneIndex].blocks[blockIndex]
      if (target && !target.hidden) {
        target.focus({preventScroll:true})
        const row = target.closest('.ar-lane')
        const top = row.offsetTop, bottom = top + row.offsetHeight
        if (top < this.scroll.scrollTop + 24) this.scroll.scrollTop = Math.max(0,top-24)
        else if (bottom > this.scroll.scrollTop + this.scroll.clientHeight)
          this.scroll.scrollTop = bottom-this.scroll.clientHeight
      } else this.scroll.focus({preventScroll:true})
    }
  }

  step(direction) {
    const lane = this.lanes.find(lane => lane.id===this.selection?.id)
    if (!lane) return
    const spans = lane.spans
    const next = direction>0 ? spans.find(span=>span.start>this.selection.cycle)
      : spans.filter(span=>span.start<this.selection.cycle).at(-1)
    if(next) this.select(lane.id,next.start,true)
  }

  key(event) {
    if (!this.selection || !this.score) return
    const index = this.lanes.findIndex(lane=>lane.id===this.selection.id)
    switch (event.key) {
      case 'Home': this.select(this.selection.id,clamp(Math.floor(this.cycle),0,this.score.length),true); break
      case 'End': this.select(this.selection.id,this.score.length,true); break
      case 'ArrowLeft': this.step(-1); break
      case 'ArrowRight': this.step(1); break
      case 'ArrowUp': this.select(this.lanes[Math.max(0,index-1)].id,this.selection.cycle,true); break
      case 'ArrowDown': this.select(this.lanes[Math.min(index+1,this.lanes.length-1)].id,this.selection.cycle,true); break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
  }

  update(cycle, transport = this.transport) {
    if (!this.score) return
    this.cycle = cycle
    this.transport = transport
    if (this.follow && (cycle<this.start || cycle>=this.end)) {
      const width = this.end-this.start
      this.setRange(cycle-width/4,cycle+width*.75)
    } else this.paintCursor()
    this.live.textContent = 'LIVE ' + cycle.toFixed(2)
    this.followButton.classList.toggle('selected',this.follow)
    this.followButton.setAttribute('aria-pressed',String(this.follow))
    this.seekState()
  }

  seekState() {
    const cycle = this.selection?.cycle
    this.seekButton.disabled = this.selection?.cue===true || !Number.isInteger(cycle) || !this.transport ||
      cycle<this.transport.min || cycle>this.transport.max
    this.seekButton.textContent = Number.isFinite(cycle) ? 'Seek ' + cycle : 'Seek'
  }

  paintCursor() {
    const width = this.end-this.start
    for (const {cursor} of this.elements || []) {
      cursor.hidden = this.cycle<this.start || this.cycle>this.end
      cursor.style.left = pct((this.cycle-this.start)/width)
    }
  }

  paint() {
    if (!this.score) return
    const width = this.end-this.start
    this.range.textContent = Math.round(this.start)+'–'+Math.round(this.end)+' / '+this.score.length+' cycles'
    this.axis.replaceChildren()
    const tick = Math.max(1,Math.pow(2,Math.ceil(Math.log2(width/8))))
    for(let n=Math.ceil(this.start/tick)*tick;n<=this.end;n+=tick) {
      const marker = add(this.axis,'span','ar-tick',String(n))
      marker.style.left = pct((n-this.start)/width)
    }
    const picked = this.selectedSpan()
    this.lanes.forEach((lane,i) => {
      lane.spans.forEach((span,j)=>{
        const el = this.elements[i].blocks[j]
        el.hidden = span.end<=this.start || span.start>=this.end
        el.style.left = pct((Math.max(span.start,this.start)-this.start)/width)
        el.style.width = pct(Math.max(0,Math.min(span.end,this.end)-Math.max(span.start,this.start))/width)
        const active = lane.id===this.selection?.id && span===picked
        el.classList.toggle('ar-picked',active)
        el.classList.toggle('ar-occurrence',!active && lane.id===this.selection?.id && !!picked?.id && span.id===picked.id)
        el.tabIndex = active ? 0 : -1
      })
    })
    this.score.cues.forEach((cue,i)=>{
      const el = this.cueMarkers[i]
      el.hidden = cue.at<this.start || cue.at>this.end
      el.classList.toggle('selected',this.selection?.cue===true && this.selection.cycle===cue.at)
    })
    const lane = this.lanes.find(l=>l.id===this.selection?.id)
    this.detail.textContent = this.selection?.cue ? this.score.cues.find(cue=>cue.at===this.selection.cycle)?.label || '' : picked ? [lane.label,picked.band,picked.phrase,picked.notation || picked.label,picked.start+'–'+picked.end].filter(Boolean).join(' · ') :
      (lane ? lane.label+' · Cycle '+this.selection.cycle : '')
    this.sourceButton.disabled = !picked?.source
    this.occurrences.replaceChildren()
    if (picked?.id) {
      const matches = lane.spans.filter(span=>span.id===picked.id)
      for (const span of matches) button(this.occurrences,String(span.start),()=>this.select(lane.id,span.start,true))
    }
    this.seekState()
    this.paintCursor()
  }
}

class Panel {
  constructor(view,getSelection,getProvider,state = {},workspace) {
    this.view = view
    this.getProvider = getProvider
    this.element = document.createElement('section')
    this.element.className = 'tidal-arrangement'
    this.arrangement = new Arrangement(this.element,values=>this.sendDiscrete(values),
      source=>this.sourceLine(source),state)
    this.source = add(this.element,'pre','ar-source')
    this.source.hidden = true
    this.arrangement.closeSource=()=>{this.source.hidden=true;this.source.textContent=''}
    this.commandStatus = add(this.element,'div','ar-command-status')
    this.commandStatus.setAttribute('role','status')
    this.commandStatus.hidden = true
    this.details = add(this.element,'details','ar-details')
    add(this.details,'summary','','Live detail · Written and performed')
    this.title = add(this.details,'div','ar-detail-title')
    this.content = add(this.details,'div','ar-detail-content')
    this.details.hidden = true
    this.element.appendChild(view.element)
    this.reader = new Reader(getSelection,getProvider,(frame,score,transport)=>this.receive(frame,score,transport))
    this.resizer = ()=>this.arrangement.size()
    window.addEventListener('resize',this.resizer)
  }

  show(visible) {
    this.view.show(visible)
    if (visible) this.reader.resume()
    else {
      this.cancelDrag('XY drag cancelled because the panel was hidden.')
      this.reader.suspend()
    }
  }

  dispose() {
    this.show(false)
    this.reader.dispose()
    window.removeEventListener('resize',this.resizer)
  }

  serialize() { return {height:this.arrangement.height} }

  feedback(message) {
    this.commandStatus.textContent = message
    this.commandStatus.hidden = !message
  }

  cancelDrag(message) {
    if (this.pendingDrag && message) this.feedback(message)
    clearTimeout(this.dragTimer)
    this.dragTimer = null
    this.pendingDrag = null
    this.drag = null
  }

  sameBinding(binding) {
    return this.reader.ready && binding.selection===this.reader.selection &&
      binding.generation===this.reader.generation
  }

  sendDiscrete(values) {
    this.cancelDrag()
    const sent = this.reader.send(values)
    this.feedback(sent ? '' : this.reader.busy ? 'Command slot busy. Try again.' : 'Command rejected. Check live connection and bounds.')
    return sent
  }

  queueDrag(event) {
    const binding = this.drag
    if (!binding || event.pointerId!==binding.pointerId) return
    if (!this.sameBinding(binding)) {
      this.cancelDrag('XY drag cancelled because the arrangement changed.')
      return
    }
    const rect = this.pad.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    this.pendingDrag = {
      binding, expires:performance.now()+dragMaxAge,
      values:[clamp(Math.round(127*(event.clientX-rect.left)/rect.width),0,127),
        clamp(Math.round(127*(rect.bottom-event.clientY)/rect.height),0,127)]
    }
    // A pending drag has a single timer. Subsequent motion updates the
    // pending coordinates, including the final pointerup coordinates.
    if (!this.dragTimer) this.flushDrag()
  }

  flushDrag() {
    clearTimeout(this.dragTimer)
    this.dragTimer = null
    const pending = this.pendingDrag
    this.pendingDrag = null
    if (!pending) return
    const current = this.sameBinding(pending.binding)
    if (!current || performance.now()>=pending.expires) {
      this.cancelDrag()
      this.feedback(current ? 'XY command slot stayed busy. Try again.' : 'XY drag cancelled because the arrangement changed.')
      return
    }
    // send refreshes the reader synchronously. A changed binding must not
    // turn the old queued coordinates into a command for the new score.
    const sent = this.reader.send(pending.values)
    if (sent) {
      this.feedback('')
    } else if (this.reader.busy && this.sameBinding(pending.binding)) {
      this.pendingDrag = pending
      this.feedback('Command slot busy. Waiting to send latest XY position.')
      this.dragTimer = setTimeout(()=>this.flushDrag(),dragRetryMs)
    } else {
      this.cancelDrag()
      this.feedback('XY command rejected. Check live connection.')
    }
  }

  sourceLine(source) {
    this.source.hidden = false
    try {
      const value = this.getProvider()?.sourceLine(source)
      if (typeof value !== 'string') throw Error('Source unavailable')
      this.source.textContent = source.file+' · '+source.line+'\n'+value
    } catch {
      this.source.textContent = 'Source changed or unavailable.'
      this.arrangement.sourceButton.disabled = true
    }
  }

  receive(frame,score,transport) {
    if (!frame) {
      this.cancelDrag('XY drag cancelled because the arrangement disconnected.')
      this.arrangement.setScore(null)
      this.details.hidden = true
      this.source.hidden = true
      this.signature = null
      this.element.classList.remove('ar-active')
      return
    }
    const binding = this.pendingDrag?.binding || this.drag
    if (binding && !this.sameBinding(binding))
      this.cancelDrag('XY drag cancelled because the arrangement changed.')
    const signature = JSON.stringify(score)
    if (signature!==this.signature) {
      this.signature = signature
      this.arrangement.setScore(score)
      this.source.hidden = true
      this.source.textContent = ''
    }
    this.element.classList.add('ar-active')
    this.arrangement.title.textContent = score.title + (score.revision ? ' · Written score '+score.revision : '') +
      (frame[11] ? ' · Loop '+frame[11][0]+'–'+(frame[11][0]+frame[11][1]) : '')
    this.arrangement.update(transport.local,transport)
    this.details.hidden = false
    this.paintDetail(frame,transport)
  }

  buildDetail(frame) {
    const [,,,controls,,rows,anchors,,,descriptor] = frame
    this.content.replaceChildren()
    const grid = add(this.content,'div','ar-hit-grid')
    for (const label of ['Track','Cycle phase','Written → performed']) add(grid,'strong','ar-column',label)
    this.reader.detailRows = rows.map(([id],i)=>{
      add(grid,'span','ar-detail-name','d'+id+' '+descriptor[3][i])
      const hits = add(grid,'div','ar-hits')
      const cursor = add(hits,'span','ar-phase')
      const position = add(grid,'span','ar-position')
      return {hits,cursor,position}
    })
    const side = add(this.content,'div','ar-controls')
    this.reader.mode = add(side,'strong','ar-mode')
    this.pad = add(side,'button','ar-pad')
    this.pad.type = 'button'
    this.pad.setAttribute('aria-label','XY position')
    this.pad.onpointerdown = event=>{
      if (event.button!==0) return
      this.cancelDrag()
      this.drag = {pointerId:event.pointerId,selection:this.reader.selection,generation:this.reader.generation}
      this.pad.setPointerCapture(event.pointerId)
      this.queueDrag(event)
    }
    this.pad.onpointermove = event=>this.queueDrag(event)
    this.pad.onpointerup = event=>{
      if (this.drag?.pointerId!==event.pointerId) return
      this.queueDrag(event)
      this.drag = null
    }
    this.pad.onpointercancel = event=>{
      if (this.drag?.pointerId===event.pointerId) this.cancelDrag('XY drag cancelled.')
    }
    this.pad.onlostpointercapture = this.pad.onpointercancel
    this.pad.onkeydown = event=>{
      const delta = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,1],ArrowDown:[0,-1]}[event.key]
      if(!delta) return
      event.preventDefault()
      this.sendDiscrete(delta.map((v,i)=>clamp(this.cc[i]+v,0,127)))
    }
    for (const [label,x,y] of anchors) {
      const point = add(this.pad,'span','ar-anchor')
      point.style.left = pct(x/127)
      point.style.bottom = pct(y/127)
      point.title = label
    }
    this.dot = add(this.pad,'span','ar-dot')
    const select = this.anchorSelect = add(side,'select','input-select')
    select.setAttribute('aria-label','Select anchor')
    add(select,'option','','Choose anchor').value = ''
    anchors.forEach(([label],i)=>{add(select,'option','',label).value=String(i)})
    select.onchange=()=>{if(select.value!=='') this.sendDiscrete(anchors[Number(select.value)].slice(1))}
    button(side,'Reset controls',()=>this.sendDiscrete([]))
    this.controlValues = add(side,'div','ar-control-values')
    this.seek = add(side,'input','input-number')
    this.seek.type = 'number'
    this.seek.step = '1'
    this.seek.setAttribute('aria-label','Seek to cycle')
    this.seekBounds = null
    button(side,'Seek',()=>{
      if (this.seek.value!=='' && this.seek.checkValidity()) this.sendDiscrete([Number(this.seek.value)])
      else {
        this.cancelDrag()
        this.feedback('Choose a cycle within the seek bounds.')
      }
    })
  }

  paintDetail(frame,transport) {
    const [,,cycle,controls,xy,rows,anchors,,,descriptor,,loop] = frame
    const signature=JSON.stringify([descriptor,anchors])
    if (signature!==this.detailSignature || !this.reader.detailRows) {
      this.detailSignature=signature
      this.buildDetail(frame)
    }
    this.reader.title=this.title
    const {local,min,max}=transport
    const context=loop ? 'Loop phase '+(local-loop[0]).toFixed(2)+' · Transport '+cycle.toFixed(2)
      : descriptor[2] ? 'Repeat '+(Math.floor(cycle/descriptor[1])+1) : 'Scheduled'
    this.title.textContent=descriptor[0]+' · '+context+' · '+local.toFixed(2)+' cycles · ○ Written   ● Performed'
    this.cc=controls
    const stopped = rows.every(row=>row[4][0]===-1)
    this.reader.mode.textContent=stopped ? 'Stopped' : xy ? 'XY active' : loop ? 'Looping' : descriptor[2] ? 'Repeating' : 'Scheduled'
    const selected = anchors.findIndex(([,x,y])=>x===controls[0] && y===controls[1])
    // Scheduled feedback can coincide with an anchor. Keep the picker empty
    // until XY is active so that the same point can be chosen after reset.
    this.anchorSelect.value = !stopped && xy && selected>=0 ? String(selected) : ''
    this.dot.hidden = stopped
    this.dot.style.left=pct(controls[0]/127)
    this.dot.style.bottom=pct(controls[1]/127)
    this.controlValues.textContent=descriptor[4].map((label,i)=>label+' '+controls[i]).join(' · ')
    if (!this.seekBounds || this.seekBounds.min!==min || this.seekBounds.max!==max) {
      this.seekBounds = {min,max}
      this.seek.min=min
      this.seek.max=max
      if (!this.seek.value || Number(this.seek.value)<min || Number(this.seek.value)>max) this.seek.value=min
    }
    rows.forEach((row,i)=>{
      const [, ,written,played,[scheduled,effective,held],status]=row
      const {hits,cursor,position}=this.reader.detailRows[i]
      const key=JSON.stringify([written,played])
      if(hits.dataset.steps!==key) {
        hits.dataset.steps=key
        hits.replaceChildren(cursor)
        for(const [name,steps] of [['written',written],['played',played]]) {
          for (const at of steps) add(hits,'span',name).style.left=pct(at)
        }
        hits.title='Written '+written.join(', ')+' · Performed '+played.join(', ')
      }
      cursor.style.left=pct(cycle-Math.floor(cycle))
      const label=n=>n<0?'Stopped':anchors[n][0]
      const protectedPosition = held && scheduled>=0
      position.classList.toggle('protected',protectedPosition)
      position.textContent=status==='off'?'Off':
        (status==='override'?'Edit set · ':'')+label(scheduled)+(scheduled!==effective?' → '+label(effective):'')+(protectedPosition?' · held':'')
    })
  }
}

module.exports = Panel
