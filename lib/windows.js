'use strict'

// Clock Passes windows use the current same-session span and committed settings.
function windowAt(frame, behavior, setting) {
  if (!frame || behavior !== 'passes') return null
  const {span,cycle} = frame
  if (!Number.isFinite(span) || span<=0 || span>1e9 ||
      !Number.isFinite(cycle) || Math.abs(cycle)>1e9) return null
  const widths = typeof setting==='string' && setting.length<=4096
    ? setting.trim().split(/ +/,257).map(x=>/^\d+$/.test(x)?Number(x):NaN)
    : [setting]
  if (widths.length>256 || widths.some(x=>!Number.isInteger(x)||x<1||x>1e6)) return null
  const snap = (x,scale=x) => Math.abs(x-Math.round(x))<=Number.EPSILON*scale*2 ? Math.round(x) : x
  const absolute = Math.max(0,cycle)
  const pass = Math.floor(snap(absolute/span))
  if (!Number.isSafeInteger(pass+1)) return null
  const origin = pass*span
  const local = snap(Math.max(0,absolute-origin),absolute)
  const period = widths.reduce((a,b)=>a+b,0)
  const locate = t => {
    const times = Math.floor(t/period)
    let start = times*period
    for (const [i,width] of widths.entries()) {
      if (t<start+width) return {index:times*widths.length+i+1,start,end:Math.min(span,start+width)}
      start+=width
    }
  }
  const slot = locate(local)
  if (slot.end<=local || origin+slot.end<=origin+slot.start) return null
  return {cycle,pass:pass+1,index:slot.index,count:locate(Math.ceil(span)-1).index,
    start:origin+slot.start,end:origin+slot.end,remaining:slot.end-local}
}
module.exports = windowAt
