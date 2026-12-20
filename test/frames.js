const session = 'p-123-' + 'ab'.repeat(16)
function frames(sequence = 1, sampledAt = 10000) {
  const common = {version:1, session, sequence, sampledAt}
  return {
    transport:{...common, cycle:13.25, bpm:120, beatsPerCycle:4},
    tracks:{...common, version:2, tracks:[{id:1,start:13,cycles:[[['bd',0]],[],null,[['bd',0],['sd',0.5]]]}]}
  }
}
module.exports = {session, frames}
