'use strict'

function anchor(frame, wall, mono, previous) {
  const rate = frame.bpm / (60000 * frame.beatsPerCycle)
  const age = Math.max(0, wall - frame.sampledAt)
  const position = frame.cycle + age*rate
  const delta = previous-position
  // Ease only sub-frame jitter. Never drag a seek backwards through pages
  // or let the correction reverse a slow clock.
  const correction = Math.abs(delta)<=Math.min(.008,rate*60) ? delta : 0
  return now => position + (now-mono)*rate + correction*Math.max(0,1-(now-mono)/100)
}

function lengthInCycles(text, unit, frame) {
  const value = text.trim()
  const clock = /^(\d+):([0-5]\d)$/.exec(value)
  let n = /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value) ? Number(value) : NaN
  if (unit === 'Minutes') {
    if (!frame) throw Error('Minutes require a connected interpreter.')
    if (clock) n = Number(clock[1]) + Number(clock[2])/60
    n *= frame.bpm / frame.beatsPerCycle
  }
  if (!(n >= 0.25 && n <= 512)) throw Error('Use 0.25–512 cycles or equivalent minutes (decimal or MM:SS).')
  return n
}

// Page boundaries only clip intervals. The track origin stays at cycle zero.
function page(cycle, length) {
  const absolute=Math.max(0,cycle)
  const quotient=absolute/length
  const nearest=Math.round(quotient)
  const snapped=Math.abs(quotient-nearest)<=Number.EPSILON*quotient*2 ? nearest : quotient
  // Use the same raw pass product as Clock. If a number just below a
  // boundary snaps to the next pass, keep it inside the displayed interval.
  return Math.min(absolute,Math.floor(snapped)*length)
}

// Keep a selection inside its half-open interval at every supported scale.
function interiorEnd(at,end) {
  return Math.max(at,end-Math.max(Number.MIN_VALUE,Number.EPSILON*Math.abs(end)*8))
}

// These are display aliases for known drum banks only. Keep the exact sample
// names in the detail text, including names with a different spelling.
const drum = name => name.replace(/^(?:doepferms404|rolandtr808|viscospacedrum)(bd|sd|hh|sh|cp|oh)$/, '$1')

function rhythm(events) {
  if (events == null) return {label:'?', detail:'Unknown', kind:'unknown'}
  if (!events.length) return {label:'—', detail:'Verified rest', kind:'rest'}
  const groups = new Map()
  for (const [name,offset] of events) {
    if (!groups.has(name)) groups.set(name,[])
    groups.get(name).push(offset)
  }
  const labels = []
  for (const [name,offsets] of groups) {
    const hits = offsets.filter(x=>x>=0).sort((a,b)=>a-b)
    const regular = hits.length && hits.every((x,i)=>Math.abs(x-i/hits.length)<1e-8)
    if (offsets.includes(-1)) labels.push(drum(name)+' hold')
    if (hits.length) labels.push(drum(name)+(regular
      ? (hits.length>1?'*'+hits.length:'')
      : '@'+hits.map(x=>+x.toFixed(3)).join(',')))
  }
  return {label:labels.join(' + '), kind:'sample', detail:events.map(([name,offset])=>
    name+' '+(offset===-1?'held':'@ '+offset)).join(' · ')}
}

// Clip absolute cells. Merge only adjacent complete cells whose ordered raw
// sample tuples agree. A section boundary always terminates a rhythm run.
function layout(row, start, length, sectionAt = () => null) {
  const end = start+length
  const blocks = []
  const push = (at,stop,events,cycle,complete = false,rawEvents=events,section=null,observed=false) => {
    if (stop<=at) return
    const description = rhythm(events)
    if (observed && events!=null) description.detail = 'Observed · '+description.detail
    const previous = blocks.at(-1)
    const cell = {at,end:stop,events,rawEvents,cycle,complete}
    if (previous?.end===at && complete && previous.complete &&
        previous.observed===observed && previous.section===section && JSON.stringify(previous.events)===JSON.stringify(events)) {
      previous.end = stop
      previous.width = (stop-previous.at)/length
      previous.cells.push(cell)
      return
    }
    blocks.push({...description, observed, events, cycle, complete, section, cells:[cell],
      index:blocks.length, at, end:stop, left:(at-start)/length,width:(stop-at)/length})
  }
  let at = start
  let known = 0
  const history = row.history ?? []
  const preview = row.cycles.map((events,i)=>[(row.previewStart ?? row.start)+i,events])
  for (const [index,[cycle,events]] of history.concat(preview).entries()) {
    const observed = index<history.length
    if (cycle+1<=start || cycle>=end) continue
    const left = Math.max(start,cycle)
    push(at,left,null)
    const right = Math.min(end,cycle+1)
    let cursor=left
    let visibleKnown=false
    // Tiny pass spans can put many boundaries inside one cycle. The viewport
    // normally clips to a single pass, but cap work for arbitrary callers.
    for (let i=0;cursor<right && i<128;i++) {
      const section=sectionAt(cursor)
      const stop=section?.end>cursor ? Math.min(right,section.end) : right
      // No duration is available to infer silence after a clipped onset.
      const visible=events?.filter(([,offset])=>offset===-1
        ? cursor===cycle : cycle+offset>=cursor && cycle+offset<stop)
      const projected=events?.length && !visible.length ? null : visible
      if (projected!=null) visibleKnown=true
      push(cursor,stop,projected,cycle,cursor===cycle && stop===cycle+1,events,section?.start,observed)
      cursor=stop
    }
    // Preserve the original sampled cycle even if a pathological boundary
    // sequence exceeds the segmentation budget.
    if (cursor<right) push(cursor,right,null,cycle,false,events)
    if (visibleKnown) known++
    at = right
  }
  push(at,end,null)
  return {blocks,known,totalKnown:history.length+row.cycles.filter(events=>events!=null).length}
}

// The domain is a zero-aligned arrangement or Clock pass. The visible
// interval follows it by default, or stays at an absolute user-pinned range.
function viewport(cycle, domain, zoom, pin = null) {
  const origin = page(cycle,domain)
  const length = Math.min(domain, Math.max(Math.min(.25,domain),zoom ?? domain))
  if (pin != null) return {start:Math.max(0,pin),length}
  const start = Math.max(origin,Math.min(Math.max(0,cycle),origin+domain-length,origin+page(cycle-origin,length)))
  return {start,length}
}

function current(blocks, cycle) {
  return blocks.find(b => b.at <= cycle && cycle < b.end)
}

module.exports = {anchor,lengthInCycles,page,layout,current,rhythm,viewport,interiorEnd}
