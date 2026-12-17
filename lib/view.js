'use strict'
const {anchor,lengthInCycles,page,layout,current} = require('./geometry')
const colors = ['#79d4b1','#84bff3','#b9a3fa','#f5a8bc','#f1c179','#bace77']
const pct = x => x*100+'%'
const format = n => String(+n.toFixed(3))
function text(el,value) {
  if (el.textContent !== value) el.textContent = value
}
function describeBlock(id,b) {
  const interval = `${b.at}–${b.end}`
  b.el.setAttribute('aria-label',`d${id}: ${b.label} · cycles ${interval}`)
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
    this.controls(header)
    const grid = add(root,'div','tt-grid')
    const ruler = add(grid,'div','tt-line tt-axis')
    add(ruler,'span','','Pattern time')
    this.axis = add(ruler,'div','tt-lane')
    add(ruler,'span','tt-right','Next in')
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

  link(source) {
    const session = source?.session
    if (session===this.linked && source?.span===this.linkSpan) return
    if (session!==this.linked) this.transport = null // never ease across owners
    this.linked = session
    this.linkSpan = source?.span
    if (source) {
      this.localLength ??= this.length
      const valid = Number.isFinite(source.span) && source.span>=.25 && source.span<=512
      this.length = valid ? source.span : this.localLength
      this.linkHint = valid ? `${source.span} cycles` : `span unavailable · local ${this.length}`
    } else {
      this.length = this.localLength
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

  receive({transport,tracks,tracksSequence}) {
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

  build(start,cycle) {
    const focus = document.activeElement
    const focusedRow = this.body.contains(focus) && this.rows.find(row=>row.blocks.some(b=>b.el===focus))
    const focusedPart = focusedRow && focusedRow.blocks.find(b=>b.el===focus)
    const shift = start-this.start
    // A page translated by whole periods has identical labels, clipping
    // and geometry. Retain the elements, not a history of previous pages.
    const repeat = !this.dirty && this.span===this.length && Number.isInteger(shift) &&
      this.rows.every(row=>shift%row.period===0)
    this.start = start
    this.span = this.length
    this.dirty = false
    text(this.detail,'')
    this.axis.replaceChildren()
    for (let i=0;i<5;i++) {
      const tick = add(this.axis,'span','tt-tick',format(start+i*this.span/5))
      tick.style.left = pct(i/5)
    }
    if (repeat) {
      for (const {id,blocks} of this.rows) {
        for (const b of blocks) {
          b.at += shift
          b.end += shift
          describeBlock(id,b)
        }
      }
      if (this.hover) {
        this.hover.title = this.hover.getAttribute('aria-label')
        text(this.detail,this.hover.title)
      }
      if (focusedPart) {
        const next = current(focusedRow.blocks,cycle) || focusedRow.blocks[0]
        focusedPart.el.tabIndex = -1
        next.el.tabIndex = 0
        next.el.focus()
        text(this.detail,next.el.getAttribute('aria-label'))
      }
      return
    }
    this.hover = null
    this.body.replaceChildren()
    this.rows = this.tracks.map(({id,sections}) => {
      const {blocks,period} = layout(sections,start,this.span)
      const row = add(this.body,'div','tt-line tt-row')
      const name = add(row,'div','tt-name')
      add(name,'b','','d'+id)
      add(name,'small','',period+(period===1?' cycle':' cycles'))
      const lane = add(row,'div','tt-lane')
      for (const b of blocks) {
        const el = b.el = add(lane,'span','tt-part',b.label)
        describeBlock(id,b)
        el.tabIndex = b===blocks[0] ? 0 : -1
        el.style.left = pct(b.left)
        el.style.width = pct(b.width)
        el.style.setProperty('--tone',colors[b.index%colors.length])
      }
      const right = add(row,'div','tt-right')
      const meter = add(add(right,'div','tt-meter'),'div','tt-fill')
      const count = add(right,'small','')
      return {id,period,blocks,meter,count}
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
      const guidance = {
        Conflict:'Ownership conflict. Close competing launches and boot a fresh interpreter.',
        Unverified:'Launch not verified. Check Diagnostics and select the matching boot.',
        Connecting:'Waiting for a verified publisher. Check Diagnostics if this continues.',
        Expired:'Transport expired or unavailable. Waiting for fresh samples.',
        'Setup error':'Setup failed. Check Diagnostics before running Setup again.'
      }
      text(this.message,guidance[this.state] || 'No active interpreter feed')
      text(this.hint,guidance[this.state] ? '' : 'Run Setup and Select Boot, then boot Tidal in a fresh window.')
      return
    }
    const cycle = this.clock(performance.now())
    if (!Number.isFinite(cycle) || Math.abs(cycle)>1e9) {
      this.receive({transport:null,tracks:[]})
      return
    }
    const start = page(cycle,this.length)
    if (this.dirty || this.start !== start || this.span !== this.length) this.build(start,cycle)
    text(this.position,`Cycle ${cycle.toFixed(2)}`)
    text(this.tempo,`${format(this.transport.bpm)} BPM`)
    text(this.message,this.rows.length ? '' : 'No verified tracks')
    text(this.hint,this.rows.length ? '' : this.waiting
      ? 'Track data unavailable or expired. Waiting for a fresh publication.'
      : 'Evaluate a helper such as t1 "<bd!8>". Ordinary replacements clear all rows.')
    this.head.hidden = cycle < 0 || !this.rows.length
    this.head.style.left = pct((cycle-start)/this.length)
    for (const row of this.rows) {
      const block = current(row.blocks,cycle)
      if (block !== row.active) {
        if (row.active) row.active.el.classList.remove('tt-active')
        row.active = block
        if (block) {
          block.el.classList.add('tt-active')
          row.meter.style.background = colors[block.index%colors.length]
        }
      }
      const remaining = block ? block.end-cycle : 0
      row.meter.style.transform = `scaleX(${block ? remaining/(block.end-block.at) : 0})`
      text(row.count,block ? remaining.toFixed(2) : '—')
    }
    if (this.frame === null) this.frame = requestAnimationFrame(this.tick)
  }
}
module.exports = View
