'use strict'
const {anchor,lengthInCycles,page,layout,current} = require('./geometry')
const windowAt = require('./windows')
const colors = ['#79d4b1','#84bff3','#b9a3fa','#f5a8bc','#f1c179','#bace77']
const pct = x => x*100+'%'
const format = n => String(+n.toFixed(3))
function text(el,value) {
  if (el.textContent !== value) el.textContent = value
}
function describeBlock(id,b) {
  const interval = `${b.at}–${b.end}`
  b.el.setAttribute('aria-label',`d${id}: ${b.label} · cycles ${interval} · ${b.detail}`)
}
function add(parent,tag,cls,label) {
  const el = document.createElement(tag)
  el.className = cls
  if (label) el.textContent = label
  parent.appendChild(el)
  return el
}

class View {
  constructor(length) {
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
    const inspect = event=>{
      const part = event.target.closest('.tt-part')
      if (part) {
        const label = part.getAttribute('aria-label')
        if (event.type==='mouseover') {
          this.hover = part
          part.title = label
        }
        text(this.detail,label)
      }
    }
    this.body.addEventListener('focusin',inspect)
    this.body.addEventListener('focusout',()=>text(this.detail,''))
    this.body.onmouseover = inspect
    this.body.onmouseout = ()=>{
      this.hover?.removeAttribute('title')
      this.hover = null
      text(this.detail,document.activeElement?.closest('.tt-part')?.getAttribute('aria-label') || '')
    }
    this.body.onkeydown = event=>{
      const part = event.target.closest('.tt-part')
      if (!part) return
      const next = {ArrowLeft:part.previousElementSibling,ArrowRight:part.nextElementSibling,
        Home:part.parentNode.firstElementChild,End:part.parentNode.lastElementChild}[event.key]
      if (next) {
        event.preventDefault()
        event.stopPropagation()
        part.tabIndex = -1
        next.tabIndex = 0
        next.focus()
      }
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

  link(source,settings) {
    this.gridSettings = settings
    const session = source?.session
    if (session===this.linked && source?.span===this.linkSpan) return
    if (session!==this.linked) this.transport = null // never ease across owners
    this.linked = session
    this.linkSpan = source?.span
    if (source) {
      this.localLength ??= this.length
      const valid = Number.isFinite(source.span) && source.span>0 && source.span<=1e9
      this.length = valid && source.span>=.25 && source.span<=512 ? source.span : this.localLength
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
      this.hover?.removeAttribute('title')
      this.hover = null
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
    this.sampledAt = tracksSampledAt
    this.waiting = tracksSequence===null
    if (transport && transport !== this.transport) {
      const now = performance.now()
      this.clock = anchor(transport,Date.now(),now,this.transport ? this.clock(now) : undefined)
    }
    this.transport = transport
    this.tracks = transport ? tracks : []
    const key = JSON.stringify(this.tracks)
    if (key !== this.key) {
      this.key = key
      this.dirty = true
      text(this.detail,'')
      if (!this.visible || !this.tracks.length) {
        this.hover = null
        this.body.replaceChildren()
        this.rows = []
      }
    }
    this.paint()
  }

  build(start,cycle,length) {
    const focus = document.activeElement
    const focusedRow = this.body.contains(focus) && this.rows.find(row=>row.blocks.some(b=>b.el===focus))
    const focusedPart = focusedRow && focusedRow.blocks.find(b=>b.el===focus)
    this.start = start
    this.span = length
    this.dirty = false
    text(this.detail,'')
    this.axis.replaceChildren()
    for (let i=0;i<5;i++) {
      const tick = add(this.axis,'span','tt-tick',format(start+i*this.span/5))
      tick.style.left = pct(i/5)
    }
    this.hover = null
    this.body.replaceChildren()
    this.rows = this.tracks.map(track => {
      const {id} = track
      const {blocks} = layout(track,start,this.span)
      const row = add(this.body,'div','tt-line tt-row')
      const name = add(row,'div','tt-name')
      add(name,'b','','d'+id)
      const rhythm = add(name,'small','tt-rhythm')
      const lane = add(row,'div','tt-lane')
      for (const b of blocks) {
        const el = b.el = add(lane,'span','tt-part tt-'+b.kind,b.label)
        describeBlock(id,b)
        el.tabIndex = b===blocks[0] ? 0 : -1
        el.style.left = pct(b.left)
        el.style.width = pct(b.width)
        el.style.setProperty('--tone',colors[b.index%colors.length])
        if (b.events?.length) {
          const samples = [...new Set(b.events.map(([name])=>name))]
          for (const [name,offset] of b.events) {
            const onset = b.cycle+offset
            if (offset!==-1 && (onset<b.at || onset>=b.end)) continue
            const mark = add(el,'i',offset===-1?'tt-held':'tt-hit')
            mark.setAttribute('aria-hidden','true')
            mark.style.left = pct(offset===-1 ? 0 : (onset-b.at)/(b.end-b.at))
            mark.style.top = pct(samples.indexOf(name)/samples.length)
            mark.style.height = pct(1/samples.length)
          }
        }
      }
      const right = add(row,'div','tt-right')
      const meter = add(add(right,'div','tt-meter'),'div','tt-fill')
      const count = add(right,'small','')
      return {id,blocks,meter,count,rhythm}
    })
    if (focusedPart) {
      const row = this.rows.find(r=>r.id===focusedRow.id)
      if (!row) return
      const next = row.blocks.find(b=>b.at===focusedPart.at && b.label===focusedPart.label)
        || current(row.blocks,cycle) || row.blocks[0]
      row.blocks[0].el.tabIndex = -1
      next.el.tabIndex = 0
      next.el.focus()
      text(this.detail,next.el.getAttribute('aria-label'))
    }
  }

  paint() {
    if (this.visible && this.transport) this.checkExpiry?.()
    if (!this.visible || !this.transport) {
      if (this.frame !== null) cancelAnimationFrame(this.frame)
      this.frame = null
      if (!this.visible) return
      this.head.hidden = true
      this.axis.replaceChildren()
      this.dirty = true
      text(this.position,'Offline')
      text(this.tempo,'')
      text(this.window,'')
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
    const grid = this.linked && windowAt({...this.transport,cycle},this.gridSettings?.mode,this.gridSettings?.width)
    const start = grid ? grid.start : page(cycle,this.length)
    const length = grid ? grid.end-grid.start : this.length
    if (this.dirty || this.start !== start || this.span !== length) this.build(start,cycle,length)
    text(this.window,grid ? `Clock · Pass ${grid.pass} · Window ${grid.index}/${grid.count} · ${grid.remaining.toFixed(2)} cycles left` : 'Clock windows unavailable')
    const age = Math.max(0,Date.now()-this.sampledAt)
    text(this.freshness,this.rows.length && Number.isSafeInteger(this.sampledAt) && Number.isFinite(age)
      ? `Sampled controls · ${Math.floor(age/100)/10}s ago` : '')
    text(this.position,`Cycle ${cycle.toFixed(2)}`)
    text(this.tempo,`${format(this.transport.bpm)} BPM`)
    text(this.message,this.rows.length ? '' : 'No verified tracks')
    text(this.hint,this.rows.length ? 'Best-effort preview · ? unknown · — rest · hold sustained'
      : this.waiting ? 'Track data unavailable or expired. Waiting for a fresh publication.'
      : 'Evaluate a helper such as t1 $ s "bd*2". Ordinary replacements clear all rows.')
    this.head.hidden = cycle < 0 || !this.rows.length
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
      row.meter.style.transform = `scaleX(${grid ? grid.remaining/length : 0})`
      row.meter.style.background = colors[0]
      text(row.count,grid ? grid.remaining.toFixed(2) : '—')
    }
    if (this.frame === null) this.frame = requestAnimationFrame(this.tick)
  }
}
module.exports = View
