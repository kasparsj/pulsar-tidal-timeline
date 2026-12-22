'use strict'

// Clock v1 timestamps describe transport, not acceptance of score evaluations.
// Its installed facade checks that the original GHCi is still current. Verify
// the provider and registration alongside the facade so a different session
// cannot silently acquire a previously loaded arrangement.
class ArrangementClock {
  constructor(host, providers, onBind = () => {}) {
    this.onBind = onBind
    this.host = host
    this.providers = providers
    this.reset()
  }

  interpreter() {
    const current = this.host.packages.getActivePackage('tidalcycles')?.mainModule?.repl?.ghci
    const child = current?.process
    return child?.stdin?.writable && !child.killed &&
      child.exitCode === null && child.signalCode === null ? current : null
  }

  reset() {
    this.interpreterAtPreload = this.interpreter()
    this.binding = null
    this.sessionChanged = false
    this.last = null
    this.interrupted = false
    // Bind now if a valid Clock is already running, including during rendering.
    this.read({start:0,cycles:0})
  }

  disconnect() {
    this.interrupted = true
    return null
  }

  read(result) {
    if (!result) return null
    try {
      const current = this.interpreter()
      if (current && this.interpreterAtPreload && this.interpreterAtPreload !== current)
        this.sessionChanged = true
      if (this.sessionChanged || !current)
        return this.disconnect()

      const owner = this.host.packages.getActivePackage('pulsar-tidal-clock')?.mainModule
      if (!owner || owner.session !== current || this.providers.size !== 1)
        return this.disconnect()
      const [{api}] = this.providers
      if (api !== owner.transport?.api || api.version !== 1 ||
          !/^[0-9a-f]{32}$/.test(owner.token) || owner.bridge?.expectedToken !== owner.token)
        return this.disconnect()

      const frame = api.snapshot()
      const snapshot = owner.snapshot
      if (!frame || frame.version !== 1 || snapshot?.status !== 'online' ||
          !/^p-[1-9]\d*-[0-9a-f]{32}$/.test(frame.session) ||
          !frame.session.endsWith('-' + owner.token) ||
          frame.session !== snapshot.session || frame.sequence !== snapshot.sequence ||
          frame.sampledAt !== snapshot.sampledAt || frame.cycle !== snapshot.cycle ||
          frame.publisher !== (snapshot.publisher ?? null) ||
          !Number.isSafeInteger(frame.sequence) || frame.sequence < 0 ||
          !Number.isSafeInteger(frame.sampledAt) ||
          Date.now() - frame.sampledAt < 0 || Date.now() - frame.sampledAt >= 3000 ||
          !Number.isFinite(frame.cycle) || Math.abs(frame.cycle) > 1e9)
        return this.disconnect()

      if (!this.binding) {
        this.binding = {current, api, session:frame.session, publisher:frame.publisher}
        this.interpreterAtPreload = current
        this.onBind(current)
      }
      const bound = this.binding
      if (bound.current !== current || bound.api !== api ||
          bound.session !== frame.session || bound.publisher !== frame.publisher) {
        this.sessionChanged = true
        return this.disconnect()
      }

      if (this.last) {
        const {sequence,sampledAt,cycle} = this.last
        if (frame.sequence < sequence || frame.sampledAt < sampledAt ||
            (frame.sequence === sequence && (this.interrupted ||
              frame.sampledAt !== sampledAt || frame.cycle !== cycle)))
          return this.disconnect()
      }
      this.last = frame
      this.interrupted = false
      if (frame.cycle < result.start) return null
      const end = result.start + result.cycles
      // The final manual actions still matter after the playhead exits.
      if (frame.cycle >= end)
        return result.cues?.some(cue => cue.cycle === end) ? {cueCycle:end} : null

      // Clock itself selects Passes or Overtime. A span alone cannot identify
      // the pass. Check its position against the very same sampled cycle.
      const position = owner.livePosition
      let pass = null
      if (position && Number.isSafeInteger(position.pass) && position.pass > 0 &&
          Number.isFinite(frame.span) && frame.span > 0 &&
          position.span === frame.span &&
          position.start === (position.pass - 1) * frame.span &&
          Number.isFinite(position.current) && position.current >= 0 &&
          position.current < frame.span &&
          Math.abs(position.start + position.current - frame.cycle) <= 1e-6)
        pass = position.pass
      return {cycle:frame.cycle,pass}
    } catch {
      return this.disconnect()
    }
  }
}

module.exports = ArrangementClock
