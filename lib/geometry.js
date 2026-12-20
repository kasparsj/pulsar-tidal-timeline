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
const boundary = n => Number(n.toPrecision(15))
function page(cycle, length) {
  const index = Math.floor(Math.max(0,cycle)/length)
  const next = boundary((index+1)*length)
  const start = boundary(index*length)
  if (cycle >= next) return next
  return index && cycle < start ? boundary((index-1)*length) : start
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

// A sampled row contains absolute cycles only. Clip to the display window
// and fill its unsampled extent with one unknown block on either side.
function layout(row, start, length) {
  const end = boundary(start+length)
  const blocks = []
  const push = (at,stop,events,cycle) => {
    if (stop<=at) return
    const description = rhythm(events)
    blocks.push({...description, events, cycle, index:blocks.length, at, end:stop,
      left:(at-start)/length,width:(stop-at)/length})
  }
  let at = start
  for (const [i,events] of row.cycles.entries()) {
    const cycle = row.start+i
    if (cycle+1<=start || cycle>=end) continue
    const left = Math.max(start,cycle)
    push(at,left,null)
    const right = Math.min(end,cycle+1)
    // No duration is available to infer silence after a clipped onset.
    const visible = events?.filter(([,offset]) => offset===-1
      ? left===cycle : cycle+offset>=left && cycle+offset<right)
    push(left,right,events?.length && !visible.length ? null : visible,cycle)
    at = right
  }
  push(at,end,null)
  return {blocks}
}

function current(blocks, cycle) {
  return blocks.find(b => b.at <= cycle && cycle < b.end)
}

module.exports = {anchor,lengthInCycles,page,layout,current,rhythm}
