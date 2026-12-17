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

function layout(sections, start, length) {
  const period = sections.reduce((sum,[,n]) => sum+n,0)
  const blocks = []
  let at = start - start%period
  const limit = boundary(start+length)
  while (at < limit) {
    for (const [index,[label,n]] of sections.entries()) {
      const end = at+n
      if (end > start && at < limit) {
        blocks.push({label,index,at,end,left:(Math.max(start,at)-start)/length,
          width:(Math.min(end,limit)-Math.max(start,at))/length})
      }
      at = end
    }
  }
  return {period,blocks}
}

function current(blocks, cycle) {
  return blocks.find(b => b.at <= cycle && cycle < b.end)
}

module.exports = {anchor,lengthInCycles,page,layout,current}
