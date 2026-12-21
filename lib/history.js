'use strict'
const {anchor,page} = require('./geometry')

// Track and transport publications arrive independently. Only the publisher's
// first cell was queried as current. A timer can retire, never record, a cell.
class History {
  constructor() {
    this.samples = new Map()
    this.preview = []
  }

  setLength(length) {
    if (length!==this.length) this.samples.clear()
    this.length = length
  }

  receive(transport,tracks,sequence,length,ownerChanged,previous,sampledAt) {
    const rewind = previous && transport?.cycle < previous.cycle
    const fresh = sequence!==this.sequence || (ownerChanged && tracks!==this.publication)
    this.publication = tracks
    this.sequence = sequence
    if (!transport || ownerChanged || rewind || sequence==null) {
      this.samples.clear()
      this.preview = []
      this.latest = null
    }
    if (!transport || sequence==null) return
    this.setLength(length)
    if (!fresh) return

    const start = tracks[0]?.start
    // An empty publication (including hush) withdraws the current snapshot,
    // but says nothing about silence or earlier observations.
    if (start==null) {
      // Empty frames have no start. Project in either direction from the
      // transport timestamp, bounded below by the latest track start.
      const position = anchor(transport,transport.sampledAt,transport.sampledAt)(sampledAt ?? transport.sampledAt)
      const current = Math.floor(position)
      this.samples.delete(Math.max(current,this.latest ?? current))
      this.preview = []
      return
    }
    if (this.latest!=null && start<this.latest) this.samples.clear()
    this.latest = start
    this.preview = tracks
    this.samples.set(start,tracks.filter(row=>row.cycles[0]!=null)
      .map(row=>[row.id,row.cycles[0]]))
  }

  rows(cycle,length) {
    this.setLength(length)
    const current = Math.floor(cycle)
    const frontier = Math.max(current,this.latest ?? current)
    const origin = page(Math.max(cycle,frontier),length)
    const cutoff = Math.max(origin,frontier-512)
    const rows = new Map()
    for (const [at,cells] of this.samples) {
      if (at<cutoff) {
        this.samples.delete(at)
        continue
      }
      if (at>=frontier) continue
      for (const [id,events] of cells) {
        if (!rows.has(id)) rows.set(id,{id,history:[],cycles:[]})
        rows.get(id).history.push([at,events])
      }
    }
    for (const row of this.preview) {
      if (row.start+1<=origin) continue
      const skip = Math.max(0,current-row.start)
      if (skip>=row.cycles.length) continue
      rows.set(row.id,{...row,history:rows.get(row.id)?.history ?? [],
        previewStart:row.start+skip,cycles:row.cycles.slice(skip)})
    }
    return [...rows.values()].sort((a,b)=>a.id-b.id)
  }
}
module.exports = History
