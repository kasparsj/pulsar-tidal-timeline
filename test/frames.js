const session = 'p-123-' + 'ab'.repeat(16)
function frames(sequence = 1, sampledAt = 10000) {
  const common = {version:1, session, sequence, sampledAt}
  return {
    transport:{...common, cycle:13.25, bpm:120, beatsPerCycle:4},
    tracks:{...common, tracks:[{id:1, sections:[['bd!8',8],['bd*2!4',4],['[bd sd]!8',8]]}]}
  }
}
module.exports = {session, frames}
