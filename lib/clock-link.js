'use strict'

// Only the publisher selected by the verified launcher can be a witness.
// Keep the native transport gate: Clock can never extend a structural claim.
class ClockLink {
  constructor(view,association) {
    this.view = view
    this.association = association
    this.providers = new Set()
  }

  consume(api) {
    if (api?.version!==1 || typeof api.snapshot!=='function' || typeof api.subscribe!=='function')
      return {dispose() {}}
    const entry = {api}
    this.providers.add(entry)
    const dispose = () => {
      if (!this.providers.delete(entry)) return
      try { entry.subscription?.dispose() } finally { this.refresh() }
    }
    try {
      entry.subscription = api.subscribe(()=>this.refresh())
      this.refresh()
    } catch { dispose() }
    return {dispose}
  }

  refresh() {
    if (!this.association) return
    const feed = this.association.service.feed
    const native = feed?.snapshot
    const transport = native?.transport
    let clock = null
    this.reason = 'Standalone'
    if (transport && this.providers.size===1) {
      const [{api}] = this.providers
      try {
        const s = api.snapshot()
        const age = Date.now()-s?.sampledAt
        if (s) this.reason = 'Clock stream unverified'
        const pid = this.association.launch?.pid
        if (s?.version===1 && pid && feed.child===this.association.child &&
            feed.session===this.association.token && s.publisher===feed.session &&
            new RegExp(`^p-${pid}-[0-9a-f]{32}$`).test(s.session) &&
            Number.isSafeInteger(s.sequence) && s.sequence>=0 &&
            Number.isSafeInteger(s.sampledAt) && s.sampledAt>feed.offlineSince && age>=0 && age<3000 &&
            Number.isFinite(s.cycle) && Math.abs(s.cycle)<=1e9 &&
            Number.isFinite(s.bpm) && s.bpm>0 && s.beatsPerCycle===transport.beatsPerCycle) {
          clock = s
          this.reason = 'Clock'
        }
      } catch { this.reason = 'Clock unavailable' }
    } else if (this.providers.size>1) this.reason = 'Multiple Clock providers'
    // Read the same settings Clock uses, even for an unchanged transport frame.
    // Keep source intact for control requests that depend on object identity.
    const config = globalThis.atom?.config
    let settings = null
    if (clock) {
      try {
        settings = {
          mode:config?.get('pulsar-tidal-clock.endBehavior'),
          width:config?.get('pulsar-tidal-clock.cyclesPerSection')
        }
      } catch { /* Missing settings withdraw the window, not the verified transport. */ }
    }
    const settingsKey = JSON.stringify(settings)
    const unchanged = settingsKey===this.settingsKey
    if (unchanged && (this.source===clock || (clock && this.source?.session===clock.session &&
        this.source.publisher===clock.publisher && this.source.sequence===clock.sequence &&
        this.source.span===clock.span))) return
    this.source = clock
    this.settings = settings
    this.settingsKey = settingsKey
    this.render(native)
  }

  receive(native) {
    const before = this.source
    this.refresh()
    if (before===this.source) this.render(native)
  }

  render(native) {
    const s = this.source
    this.view.link(s,this.settings)
    this.view.receive({...native,transport:s || native?.transport || null})
  }

  dispose() {
    for (const entry of this.providers) entry.subscription?.dispose()
    this.providers.clear()
    this.source = this.view = this.association = null
  }
}
module.exports = ClockLink
