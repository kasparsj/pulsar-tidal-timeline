'use strict'
const {anchor,lengthInCycles,page,layout,current,viewport,interiorEnd,rhythm} = require('./geometry')
const History = require('./history')
const windowAt = require('./windows')
const colors = ['#79d4b1','#84bff3','#b9a3fa','#f5a8bc','#f1c179','#bace77']
const pct = x => x*100+'%'
const format = (n,span=1) => span<.001 ? String(n) : String(+n.toFixed(3))
function validClockSpan(span,cycle) {
  if (!Number.isFinite(span) || span<=0 || span>1e9) return false
  const position=Math.max(0,cycle || 0)
  const origin=page(position,span)
  return Number.isFinite(origin) && Number.isSafeInteger(Math.floor(position/span)) &&
    origin<=position && position<origin+span
}
const sameOwner = (a,b) => a?.session===b?.session && a?.publisher===b?.publisher
function text(el,value) {
  if (el.textContent !== value) el.textContent = value
}
function describeBlock(id,b) {
  const interval = `${b.at}–${b.end}`
  b.el.setAttribute('aria-label',`d${id}: ${b.label} · cycles ${interval} · ${b.detail}`)
}
function pointerCycle(part,event) {
  const block=part.timeline.block
  const rect=part.getBoundingClientRect()
  if (!rect.width) return block.at
  const cycle=block.at+(event.clientX-rect.left)/rect.width*(block.end-block.at)
  return Math.max(block.at,Math.min(interiorEnd(block.at,block.end),cycle))
}
function add(parent,tag,cls,label) {
  const el = document.createElement(tag)
  el.className = cls
  if (label) el.textContent = label
  parent.appendChild(el)
  return el
}

class View {
  constructor(length,localWidths = "") {
    this.localWidths = typeof localWidths==="string" ? localWidths : ""
    this.follow = true
    this.pin = null
    this.selection = null
    this.length = Number.isFinite(length) && length >= .25 && length <= 512 ? length : 20
    const root = this.element = document.createElement('section')
    root.className = 'tidal-timeline'
    const header = add(root,'div','tt-head')
    add(header,'strong','','Track timeline')
    this.position = add(header,'span','tt-position')
    this.tempo = add(header,'span','tt-tempo')
    this.window = add(header,'span','tt-window')
    this.freshness = add(header,'span','tt-freshness')
    this.controls(header)
    this.navigation(root)
    const grid = add(root,'div','tt-grid')
    const ruler = add(grid,'div','tt-line tt-axis')
    add(ruler,'span','','Preview')
    this.axis = add(ruler,'div','tt-lane')
    add(ruler,'span','tt-right','Window left')
    this.body = add(grid,'div','tt-body')
    this.message = add(root,'div','tt-message')
    this.hint = add(root,'div','tt-hint')
    this.hint.setAttribute('role','status')
    this.detail = add(root,'div','tt-detail')
    this.detail.setAttribute('role','status')
    this.body.addEventListener('focusin',event=>{
      const part = event.target.closest('.tt-part')
      if (!part || this.restoringFocus) return
      const {row,block} = part.timeline
      const cycle = this.selection?.id===row.id && current(row.blocks,this.selection.cycle)===block
        ? this.selection.cycle : block.at
      this.select(row.id,cycle)
    })
    this.body.addEventListener('focusout',()=>text(this.detail,''))
    const restoreFocusedDetail = ()=>{
      const focus = document.activeElement?.closest('.tt-part')
      text(this.detail,focus && this.selection ? this.cellDetail(focus.timeline.row.id,focus.timeline.block,this.selection.cycle) : '')
    }
    const inspectPointer = event=>{
      const part = event.target.closest('.tt-part')
      if (!part) {restoreFocusedDetail(); return}
      const {row,block} = part.timeline
      const cycle = pointerCycle(part,event)
      text(this.detail,this.cellDetail(row.id,block,cycle))
    }
    this.body.onpointermove = inspectPointer
    this.body.onmouseover = inspectPointer
    this.body.onpointerleave = restoreFocusedDetail
    this.body.addEventListener('wheel',event=>{
      if (!this.transport || !this.span) return
      if (!event.shiftKey && Math.abs(event.deltaX)<=Math.abs(event.deltaY)) return
      const delta=event.deltaX || event.deltaY
      if (!delta) return
      const width=this.axis.clientWidth
      if (!width) return
      const pixels=delta*(event.deltaMode===1 ? 16 : event.deltaMode===2 ? width : 1)
      event.preventDefault()
      // Accumulate trackpad deltas before the next animation frame.
      this.pan(pixels/width)
    },{passive:false})
    this.body.onclick = event=>{
      const part = event.target.closest('.tt-part')
      if (!part) return
      const {row} = part.timeline
      const cycle = pointerCycle(part,event)
      this.select(row.id,cycle,true)
    }
    this.body.onkeydown = event=>{
      const part = event.target.closest('.tt-part')
      if (!part) return
      let {row,block} = part.timeline
      let cycle = this.selection?.id===row.id && current(row.blocks,this.selection.cycle)===block ? this.selection.cycle : block.at
      const rowIndex = this.rows.indexOf(row)
      switch (event.key) {
        case 'ArrowLeft': {
          const previous=row.blocks[block.index-1]
          cycle=Math.max(this.start,previous && Math.floor(previous.at)===Math.floor(cycle)
            ? previous.at : Math.floor(cycle)-1)
          break
        }
        case 'ArrowRight': {
          const next=row.blocks[block.index+1]
          cycle=Math.min(interiorEnd(this.start,this.start+this.span),next && Math.floor(next.at)===Math.floor(cycle)
            ? next.at : Math.floor(cycle)+1)
          break
        }
        case 'ArrowUp': row = this.rows[Math.max(0,rowIndex-1)]; break
        case 'ArrowDown': row = this.rows[Math.min(this.rows.length-1,rowIndex+1)]; break
        case 'Home':
          event.preventDefault()
          event.stopPropagation()
          this.resetNavigation()
          this.selection={id:row.id,cycle:this.liveCycle}
          this.paint()
          return
        case 'End': cycle = interiorEnd(this.start,this.start+this.span); break
        case 'Enter': break
        case 'Escape': event.preventDefault(); event.stopPropagation(); this.followButton.focus(); this.detail.textContent=''; return
        default:return
      }
      event.preventDefault()
      event.stopPropagation()
      this.select(row.id,cycle,true)
    }
    this.head = add(add(grid,'div','tt-overlay'),'div','tt-cursor')
    this.frame = null
    this.tick = () => {
      this.frame = null
      this.paint()
    }
    this.receive({transport:null,tracks:[]})
  }

  controls(header) {
    const button = add(header,'button','btn tt-length')
    const form = add(header,'form','tt-edit native-key-bindings')
    const input = add(form,'input','input-text native-key-bindings')
    input.setAttribute('aria-label','Set length')
    const unit = add(form,'select','input-select')
    unit.setAttribute('aria-label','Length unit')
    for (const name of ['Cycles','Minutes']) add(unit,'option','',name)
    add(form,'button','btn','Set').type = 'submit'
    const cancel = add(form,'button','btn','Cancel')
    cancel.type = 'button'
    const error = add(this.element,'div','tt-error')
    error.id = 'timeline-length-error'
    input.setAttribute('aria-describedby',error.id)
    input.oninput = unit.onchange = ()=>{
      input.removeAttribute('aria-invalid')
      error.textContent = ''
    }
    error.setAttribute('role','alert')
    const close = focus => {
      form.hidden = true
      button.hidden = false
      button.disabled = !!this.linked
      button.title = this.linked ? 'Edit set length in Tidal Clock. '+this.linkHint : ''
      button.textContent = this.linked ? `Clock · ${this.linkHint}` : `Set length · ${format(this.length)} cycles`
      error.textContent = ''
      input.removeAttribute('aria-invalid')
      if (focus) button.focus()
    }
    close(false)
    this.cancel = () => close(false)
    button.onclick = () => {
      button.hidden = true
      form.hidden = false
      unit.value = 'Cycles'
      input.value = String(this.length)
      input.focus()
      input.select()
    }
    cancel.onclick = () => close(true)
    form.onkeydown = event => {
      if (event.key === 'Escape' || event.key === 'Enter' && event.target === input) {
        event.preventDefault()
        event.stopPropagation()
        if (event.key === 'Escape') close(true)
        else form.requestSubmit()
      }
    }
    form.onsubmit = event => {
      event.preventDefault()
      try {
        this.checkExpiry?.()
        if (this.linked || form.hidden) return
        this.length = lengthInCycles(input.value,unit.value,this.transport)
        this.resetNavigation()
      } catch (e) {
        error.textContent = e.message
        input.setAttribute('aria-invalid','true')
        input.focus()
        return
      }
      close(true)
      this.paint()
    }
  }

  resetNavigation() {
    this.follow = true
    this.pin = null
    this.zoom = null
    this.selection = null
    this.dirty = true
  }

  navigation(root) {
    const nav = add(root,'div','tt-navigation')
    this.nav = nav
    const button = (label,title,action)=>{
      const el = add(nav,'button','btn',label)
      el.type='button'
      el.setAttribute('aria-label',title)
      el.onclick=()=>{ if (this.transport && this.span) {action(); this.paint()} }
      return el
    }
    this.fullButton = button('Full','Full arrangement',()=>this.resetNavigation())
    button('−','Zoom out',()=>this.changeZoom(2))
    button('+','Zoom in',()=>this.changeZoom(.5))
    button('‹','Previous view',()=>this.pan(-1))
    button('›','Next view',()=>this.pan(1))
    this.followButton = button('Follow','Follow playhead',()=>{
      this.follow = !this.follow
      this.pin = this.follow ? null : this.start
      if (this.follow) this.selection = null
    })
    this.range = add(nav,'span','tt-range')
    this.manual = add(nav,'form','tt-sections native-key-bindings')
    const input = add(this.manual,'input','input-text')
    input.placeholder='e.g. 32'
    input.value=this.localWidths
    input.setAttribute('aria-label','Manual section widths in cycles')
    const apply = add(this.manual,'button','btn','Sections')
    apply.type='submit'
    this.sectionError = add(this.manual,'span','tt-section-error')
    this.sectionError.setAttribute('role','alert')
    this.manual.onsubmit=event=>{
      event.preventDefault()
      const value=input.value.trim()
      if (value && !windowAt({span:this.length,cycle:0},'passes',value)) {
        text(this.sectionError,'Use whole cycle widths separated by spaces')
        input.setAttribute('aria-invalid','true')
        return
      }
      input.removeAttribute('aria-invalid')
      text(this.sectionError,'')
      this.localWidths=value
      this.dirty=true
      this.paint()
    }
    nav.onkeydown=event=>{
      if (event.key==='Home' && event.target!==input) {
        event.preventDefault()
        event.stopPropagation()
        this.resetNavigation()
        this.paint()
      }
    }
  }

  changeZoom(factor) {
    const length = Math.min(this.length,Math.max(Math.min(.25,this.length),this.span*factor))
    const center = this.selection?.cycle ?? (this.liveCycle>=this.start && this.liveCycle<this.start+this.span
      ? this.liveCycle : this.start+this.span/2)
    this.zoom=length
    this.follow=false
    const origin=page(center,this.length)
    this.pin=Math.max(origin,Math.min(origin+this.length-length,center-length/2))
  }

  pan(direction) {
    this.pin=Math.max(0,Math.min(1e9,(this.pin ?? this.start)+direction*this.span))
    this.follow=false
    if (!this.body.contains(document.activeElement)) this.selection=null
  }

  cellDetail(id,block,cycle) {
    const cell=block.cells.find(c=>c.at<=cycle && cycle<c.end)
    const detail=`d${id} · Cycle ${Math.floor(cycle)} · ${block.label} · ${block.detail}`
    if (cell?.cycle==null || cell.complete) return detail
    const original=rhythm(cell.rawEvents)
    return `${detail} · clipped interval · full sampled cycle ${original.label} · ${original.detail}`
  }

  select(id,cycle,focus=false) {
    const row=this.rows.find(r=>r.id===id)
    const block=row && current(row.blocks,cycle)
    if (!block) return
    this.follow=false
    this.pin=this.start
    this.selection={id,cycle}
    for (const r of this.rows) for (const b of r.blocks) {
      b.el.tabIndex=b===block?0:-1
      describeBlock(r.id,b)
    }
    if (focus) {
      this.restoringFocus=true
      block.el.focus()
      this.restoringFocus=false
    }
    const detail=this.cellDetail(id,block,cycle)
    block.el.setAttribute('aria-label',detail)
    text(this.detail,detail)
  }

  link(source,settings) {
    if (JSON.stringify(this.gridSettings)!==JSON.stringify(settings)) this.dirty=true
    this.gridSettings = settings
    const session = source?.session
    const ownerChanged = session!==this.linked || source?.publisher!==this.linkPublisher
    if (!ownerChanged && source?.span===this.linkSpan) return
    if (ownerChanged) this.transport = null // never ease across owners
    this.resetNavigation()
    this.manual.hidden=!!source
    this.linked = session
    this.linkPublisher = source?.publisher
    this.linkSpan = source?.span
    if (source) {
      this.localLength ??= this.length
      const valid = validClockSpan(source.span,source.cycle)
      this.length = valid ? source.span : this.localLength
      this.linkHint = valid ? `${source.span} cycles` : `span unavailable · local ${this.length}`
    } else {
      this.length = this.localLength ?? this.length
      this.localLength = null
    }
    this.cancel()
  }

  show(visible) {
    this.visible = visible
    if (!visible) {
      this.cancel()
      text(this.detail,'')
    }
    this.paint()
  }

  status(state) {
    if (this.state===state) return
    this.state = state
    if (!this.transport && this.visible) this.paint()
  }

  receive({transport,tracks,tracksSequence,tracksSampledAt}) {
    const ownerChanged = !sameOwner(transport,this.transport)
    if (ownerChanged) this.resetNavigation()
    this.sampledAt = tracksSampledAt
    this.waiting = tracksSequence===null
    if (transport && transport !== this.transport) {
      const now = performance.now()
      this.clock = anchor(transport,Date.now(),now,!ownerChanged && this.transport ? this.clock(now) : undefined)
    }
    this.history ??= new History()
    this.history.receive(transport,tracks,tracksSequence,this.length,ownerChanged,this.transport,tracksSampledAt)
    this.transport = transport
    this.updateTracks(transport?.cycle ?? 0)
    this.paint()
  }

  updateTracks(cycle) {
    this.trackCycle = Math.floor(cycle)
    this.trackOrigin = page(cycle,this.length)
    this.tracks = this.history.rows(cycle,this.length)
    this.detail.hidden=!this.tracks.length
    const key = JSON.stringify(this.tracks)
    if (key !== this.key) {
      this.key = key
      this.dirty = true
      text(this.detail,'')
      if (!this.visible || !this.tracks.length) {
        if (!this.tracks.length) this.selection=null
        this.body.replaceChildren()
        this.rows = []
      }
    }
  }

  build(start,length) {
    const focus = document.activeElement
    const wasFocused=this.body.contains(focus)
    const scrollTop=wasFocused ? this.body.scrollTop : 0
    const selected=this.selection
    this.start = start
    this.span = length
    this.axisWidth=this.axis.clientWidth
    this.dirty = false
    text(this.detail,'')
    this.axis.replaceChildren()
    for (let i=0;i<5;i++) {
      const tick = add(this.axis,'span','tt-tick',format(start+i*this.span/5,this.span))
      tick.style.left = pct(i/5)
    }
    const markers=this.markers(start,length)
    let nextLabelPixel=0
    const width=this.axisWidth || 640
    for (const marker of markers) {
      const x=(marker.start-start)/length*width
      const labelWidth=8+String(marker.index).length*7+6
      if (x<nextLabelPixel || x+labelWidth>width) continue
      nextLabelPixel=x+labelWidth
      const label=add(this.axis,'span','tt-section-marker',`§${marker.index}`)
      label.style.left=pct((marker.start-start)/length)
      label.title=`${this.linked?'Clock':'Manual'} section ${marker.index}/${marker.count} · ${format(marker.start)}`
    }
    this.body.replaceChildren()
    this.rows = this.tracks.map(track => {
      const {id} = track
      const {blocks,known,totalKnown} = layout(track,start,this.span,c=>this.sectionAt(c))
      const row = add(this.body,'div','tt-line tt-row')
      const name = add(row,'div','tt-name')
      add(name,'b','','d'+id)
      const coverage=add(name,'small','tt-coverage',`${known}/${totalKnown} known`)
      const extent=track.cycles.length ? `[${track.start},${track.previewStart+track.cycles.length})` : 'history only'
      coverage.title=`${known} visible / ${totalKnown} known cycles · ${track.history.length} observed · preview ${extent}`
      coverage.setAttribute('aria-label',coverage.title)
      const rhythm = add(name,'small','tt-rhythm')
      const lane = add(row,'div','tt-lane')
      for (const marker of markers) {
        const line=add(lane,'i','tt-section-line')
        line.style.left=pct((marker.start-start)/length)
      }
      const result={id,blocks,rhythm}
      for (const b of blocks) {
        const el = b.el = add(lane,'span','tt-part tt-'+b.kind+(b.observed && b.kind!=='unknown'?' tt-observed':''))
        const label=add(el,'span','tt-block-label',b.label)
        if (this.axisWidth && b.width*this.axisWidth < Math.max(24,b.label.length*6+8)) label.hidden=true
        describeBlock(id,b)
        el.timeline={row:result,block:b}
        el.tabIndex = -1
        el.style.left = pct(b.left)
        el.style.width = pct(b.width)
        el.style.setProperty('--tone',colors[b.index%colors.length])
        if (b.kind!=='unknown' && b.width*width<7) {
          const density=add(lane,'i',`tt-density tt-density-${b.kind}`)
          density.style.left=pct(b.left+b.width/2)
          density.setAttribute('aria-hidden','true')
        }
        for (const cell of b.cells) {
          if (!cell.events?.length) continue
          const samples = [...new Set(b.events.map(([name])=>name))]
          for (const [name,offset] of b.events) {
            const onset = cell.cycle+offset
            if (offset!==-1 && (onset<b.at || onset>=b.end)) continue
            const mark = add(el,'i',offset===-1?'tt-held':'tt-hit')
            mark.setAttribute('aria-hidden','true')
            mark.style.left = pct(((offset===-1 ? cell.at : onset)-b.at)/(b.end-b.at))
            if (offset===-1) mark.style.width=pct((cell.end-cell.at)/(b.end-b.at))
            mark.style.top = pct(samples.indexOf(name)/samples.length)
            mark.style.height = pct(1/samples.length)
          }
        }
      }
      const right = add(row,'div','tt-right')
      const meter = add(add(right,'div','tt-meter'),'div','tt-fill')
      const count = add(right,'small','')
      const sampled=add(right,'small','tt-extent',extent)
      sampled.title=coverage.title
      return Object.assign(result,{meter,count})
    })
    const row=this.rows.find(r=>r.id===selected?.id) || this.rows[0]
    const cycle = wasFocused && selected
      ? Math.max(start,Math.min(selected.cycle,interiorEnd(start,start+length)))
      : selected?.cycle
    const block=row && (current(row.blocks,cycle) || row.blocks[0])
    if (block) {
      block.el.tabIndex=0
      if (wasFocused) {
        this.restoringFocus=true
        if (row.id===selected?.id) this.body.scrollTop=scrollTop
        block.el.focus()
        this.restoringFocus=false
        this.selection={id:row.id,cycle:cycle ?? block.at}
        text(this.detail,this.cellDetail(row.id,block,this.selection.cycle))
      }
    }
  }

  sectionAt(cycle) {
    if (this.linked) {
      if (this.length!==this.linkSpan || !validClockSpan(this.linkSpan,cycle)) return null
      return windowAt({span:this.linkSpan,cycle},this.gridSettings?.mode,this.gridSettings?.width)
    }
    return this.localWidths ? windowAt({span:this.length,cycle},'passes',this.localWidths) : null
  }

  markers(start,length) {
    const result=new Map()
    // Sample by display width to bound nodes, even for billion-cycle passes.
    const budget=Math.max(1,Math.min(128,Math.floor((this.axis.clientWidth || 640)/40)))
    const tolerance=Math.min(length/4,Number.EPSILON*Math.max(Math.abs(start),Math.abs(start+length))*4)
    const end=start+length
    const inView=section=>section && section.start>=start-tolerance && section.start<end-tolerance
    const addMarker=section=>{
      if (inView(section)) result.set(section.start,{...section,start:Math.max(start,section.start)})
    }
    let section=this.sectionAt(start)
    while (section && section.start<end-tolerance && result.size<=budget) {
      addMarker(section)
      const next=this.sectionAt(section.end)
      if (!next || next.start<=section.start) break
      section=next
    }
    if (result.size<=budget) return [...result.values()]
    result.clear()
    for (let i=0;i<=budget;i++) {
      const section=this.sectionAt(start+length*i/budget)
      addMarker(section)
    }
    return [...result.values()].sort((a,b)=>a.start-b.start)
  }

  paint() {
    if (this.visible && this.transport) this.checkExpiry?.()
    if (!this.visible || !this.transport) {
      if (this.frame !== null) cancelAnimationFrame(this.frame)
      this.frame = null
      if (!this.visible) return
      this.head.hidden = true
      text(this.range,'')
      text(this.detail,'')
      this.axis.replaceChildren()
      this.dirty = true
      text(this.position,'Offline')
      text(this.tempo,'')
      text(this.window,'')
      this.followButton.setAttribute('aria-pressed',String(this.follow))
      text(this.freshness,'')
      const guidance = {
        Conflict:'Ownership conflict. Boot a fresh interpreter to recover.',
        Unverified:'Attachment not verified. Check Diagnostics and the Tidal console.',
        Connecting:'Waiting for a verified publisher. Check Diagnostics if this continues.',
        Expired:'Transport expired or unavailable. Waiting for fresh samples.',
        Stopped:'Timeline publisher stopped. Evaluate timelineRestart in the same interpreter.'
      }
      text(this.message,guidance[this.state] || 'No active interpreter feed')
      text(this.hint,guidance[this.state] ? '' : 'Enable Auto-Start to attach to your current or next Tidal session.')
      return
    }
    const cycle = this.clock(performance.now())
    if (!Number.isFinite(cycle) || Math.abs(cycle)>1e9) {
      this.receive({transport:null,tracks:[]})
      return
    }
    this.liveCycle=cycle
    if (this.linked) {
      const valid=validClockSpan(this.linkSpan,cycle) &&
        (this.follow || validClockSpan(this.linkSpan,this.pin))
      const domain=valid ? this.linkSpan : this.localLength
      if (this.length!==domain) {
        this.length=domain
        this.linkHint=valid ? `${domain} cycles` : `span unavailable · local ${domain}`
        this.resetNavigation()
        this.cancel()
      }
    }
    if (this.trackCycle!==Math.floor(cycle) || this.trackOrigin!==page(cycle,this.length) ||
        this.history.length!==this.length) this.updateTracks(cycle)
    const grid=this.sectionAt(cycle)
    const {start,length}=viewport(cycle,this.length,this.zoom,this.follow?null:this.pin)
    if (this.dirty || this.start!==start || this.span!==length || this.axisWidth!==this.axis.clientWidth) this.build(start,length)
    const pressed=String(this.follow)
    if (this.followButton.getAttribute('aria-pressed')!==pressed) this.followButton.setAttribute('aria-pressed',pressed)
    const offscreen=cycle<start?' · playhead ←':cycle>=start+length?' · playhead →':''
    text(this.range,`${format(start,length)}–${format(start+length,length)} / ${format(this.length,this.length)} cycles${offscreen}`)
    text(this.window,grid ? `${this.linked?'Clock':'Manual'} · Pass ${grid.pass} · Window ${grid.index}/${grid.count} · ${(this.length<.001 ? format(grid.remaining,this.length) : grid.remaining.toFixed(2))} cycles left` : this.linked ? 'Clock windows unavailable' : '')
    const age = Math.max(0,Date.now()-this.sampledAt)
    text(this.freshness,this.tracks.some(track=>track.cycles.length) && Number.isSafeInteger(this.sampledAt) && Number.isFinite(age)
      ? `Sampled controls · ${Math.floor(age/100)/10}s ago` : '')
    text(this.position,`Cycle ${cycle.toFixed(2)}`)
    text(this.tempo,`${format(this.transport.bpm)} BPM`)
    text(this.message,this.rows.length ? '' : 'No verified tracks')
    text(this.hint,this.rows.length ? 'Underlined = observed · ? unknown · — queried rest · hold began earlier · top marks events, bottom marks rests'
      : this.waiting ? 'Track data unavailable or expired. Waiting for a fresh publication.'
      : 'Evaluate a helper such as t1 $ s "bd*2". Ordinary replacements clear previews.')
    this.head.hidden = cycle < start || cycle >= start+length || !this.rows.length
    this.head.style.left = pct((cycle-start)/length)
    for (const row of this.rows) {
      const block = current(row.blocks,cycle)
      if (block !== row.active) {
        if (row.active) row.active.el.classList.remove('tt-active')
        row.active = block
        if (block) {
          block.el.classList.add('tt-active')
        }
      }
      text(row.rhythm,block?.label || '?')
      row.rhythm.title = block?.detail || 'Unknown'
      row.meter.style.transform = `scaleX(${grid ? grid.remaining/(grid.end-grid.start) : 0})`
      row.meter.style.background = colors[0]
      text(row.count,grid ? (this.length<.001 ? format(grid.remaining,this.length) : grid.remaining.toFixed(2)) : '—')
    }
    if (this.frame === null) this.frame = requestAnimationFrame(this.tick)
  }
}
module.exports = View
