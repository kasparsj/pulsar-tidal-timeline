'use strict'
const {bind, limits} = require('./timeline-bridge')
const {performance} = require('perf_hooks')
const timers = require('timers')
const ttl = {transport:3000, tracks:1000}
const empty = Object.freeze([])
const positive = n => Number.isSafeInteger(n) && n > 0
const fields = (o, names) => o && typeof o === 'object' &&
  Object.keys(o).length === names.length && names.every(k => Object.prototype.hasOwnProperty.call(o,k))

function decode(channel, text, session) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > limits[channel]) return
  const frame = JSON.parse(text)
  const transport = channel === 'transport'
  const keys = ['version','session','sequence','sampledAt'].concat(
    transport ? ['cycle','bpm','beatsPerCycle'] : ['tracks'])
  if (!fields(frame, keys) || frame.version !== (transport ? 1 : 2) || frame.session !== session ||
      !positive(frame.sequence) || !positive(frame.sampledAt)) return
  if (transport) {
    if (!Number.isFinite(frame.cycle) || ![frame.bpm, frame.beatsPerCycle].every(
      n => Number.isFinite(n) && n > 0)) return
  } else {
    if (!Array.isArray(frame.tracks) || frame.tracks.length > 16) return
    const seen = new Set()
    let count = 0
    for (const row of frame.tracks) {
      if (!fields(row,['id','start','cycles']) || !positive(row.id) || row.id > 16 ||
          seen.has(row.id) || !Number.isSafeInteger(row.start) || Math.abs(row.start)>1e9 ||
          row.start!==frame.tracks[0].start || !Array.isArray(row.cycles) ||
          !row.cycles.length || (count+=row.cycles.length)>32) return
      seen.add(row.id)
      for (const cycle of row.cycles) {
        if (cycle===null) continue
        if (!Array.isArray(cycle) || cycle.length>16) return
        for (const hit of cycle) {
          if (!Array.isArray(hit) || hit.length!==2 || typeof hit[0]!=='string' ||
              !/^[a-zA-Z0-9_./-]{1,48}$/.test(hit[0]) || !Number.isFinite(hit[1]) ||
              (hit[1]!==-1 && (hit[1]<0 || hit[1]>=1))) return
          Object.freeze(hit)
        }
        Object.freeze(cycle)
      }
      Object.freeze(row.cycles)
      Object.freeze(row)
    }
    Object.freeze(frame.tracks)
  }
  // The restricted label alphabet contains no colons. Extra keys include
  // duplicate names that JSON.parse would otherwise silently overwrite.
  if (text.split(':').length-1 !== keys.length + (transport ? 0 : frame.tracks.length*3)) return
  return Object.freeze(frame)
}

class TimelineFeed {
  constructor(selection, {now = Date.now, mono = () => performance.now(), read = bind(selection)} = {}) {
    this.session = selection.session
    this.child = selection.child
    this.now = now
    this.mono = mono
    this.read = read
    this.listeners = new Set()
    this.pending = new Set()
    this.generation = 0
    this.revision = 0
    this.channels = {transport:{}, tracks:{}}
    this.losses = 0
    this.offlineSince = 0
    this.exit = () => this.dispose()
    if (this.child) this.child.once('exit',this.exit)
  }

  get snapshot() {
    this.expire()
    const {transport,tracks} = this.channels
    return Object.freeze({transport:transport.current || null,
      tracks:tracks.current ? tracks.current.tracks : empty,
      tracksSequence:tracks.current ? tracks.current.sequence : null,
      tracksSampledAt:tracks.current ? tracks.current.sampledAt : null})
  }

  subscribe(listener) {
    const value = this.snapshot
    if (this.disposed) throw Error('Disposed Timeline feed')
    this.listeners.add(listener)
    listener(value)
    return () => this.listeners.delete(listener)
  }

  notify() {
    const revision = ++this.revision
    const value = this.snapshot
    // Disposal during withdrawal clears the live set, but every listener
    // present at the loss must still receive the terminal empty snapshot.
    const recipients = value.transport ? this.listeners : [...this.listeners]
    for (const fn of recipients) {
      // A prior subscriber may have blocked past expiry or caused a clear.
      this.expire()
      if (revision !== this.revision) break
      try { fn(value) } catch (error) { console.error('Timeline subscriber',error) }
    }
  }

  clear(channel) {
    const {transport, tracks} = this.channels
    if (channel === 'transport' && transport.current) {
      this.losses++
      this.recoveryReads = 2
      this.offlineSince = Math.max(this.offlineSince,this.now(),transport.current.sampledAt)
      transport.current = null
    } else if (!tracks.current) return
    tracks.current = null
    this.notify()
  }

  expire() {
    for (const [channel,state] of Object.entries(this.channels)) {
      if (!state.current) continue
      const age = this.now() - state.current.sampledAt
      if (age < 0 || age >= ttl[channel] || this.mono() >= state.deadline) {
        this.lastError = channel+' expired or clock changed'
        this.clear(channel)
      }
    }
  }

  async poll(channel) {
    this.expire()
    if (!this.running || this.pending.has(channel)) return
    this.pending.add(channel)
    const generation = this.generation
    const losses = this.losses
    const onlineAtStart = !!this.channels.transport.current
    const started = this.mono()
    const wall = this.now()
    try {
      const state = this.channels[channel]
      let frame, text
      try {
        text = await this.read(channel)
        if (typeof text === 'string' && text !== state.lastText) {
          frame = decode(channel,text,this.session)
        }
      } catch (_) { /* Missing, partial and malformed files withdraw the claim. */ }
      if (generation !== this.generation) return
      this.expire()
      if (generation !== this.generation) return
      // A clock rollback can hide loss ordering. At reconnect the latest file
      // and one in-flight publication can both predate loss. Require a second
      // sequence advance beyond the file observed after transport recovers.
      const unchanged = state.lastText !== undefined && text === state.lastText
      if (channel === 'tracks' && this.recoveryReads && onlineAtStart &&
          losses === this.losses && (frame || unchanged)) {
        const observed = unchanged ? state.last : frame
        if (observed.sequence >= (state.last?.sequence || 0) &&
            (this.recoveryReads === 2 || observed.sequence > state.retired)) {
          this.recoveryReads--
          state.retired = Math.max(state.retired || 0, observed.sequence)
        }
      }
      if (unchanged) return
      if (!frame) {
        this.lastError = channel+' unavailable or invalid'
        return this.clear(channel)
      }
      const now = this.mono()
      const age = this.now() - frame.sampledAt
      // Charge read time even across a stalled or regressing wall clock.
      const deadline = Math.min(now - age, started - Math.max(0,wall-frame.sampledAt)) + ttl[channel]
      if (age < 0 || now >= deadline || (channel === 'tracks' && losses !== this.losses) ||
          (state.last && frame.sampledAt < state.last.sampledAt)) {
        state.retired = Math.max(state.retired || 0,frame.sequence)
        return this.clear(channel)
      }
      if (frame.sequence <= (state.retired || 0)) return this.clear(channel)
      if (state.last && frame.sequence <= state.last.sequence) return this.clear(channel)
      state.lastText = text
      state.last = frame
      if (channel === 'tracks' && (this.recoveryReads || !this.channels.transport.current ||
          frame.sampledAt <= this.offlineSince)) return
      if (channel === 'transport' && !state.current && this.losses) {
        // A pre-loss tracks file may never have been read. Require a sample
        // strictly after this reconnect, including after a wall-clock jump.
        this.offlineSince = Math.max(this.offlineSince,this.now(),frame.sampledAt)
      }
      state.current = frame
      state.deadline = deadline
      this.notify()
    } finally {
      this.pending.delete(channel)
    }
  }

  start() {
    if (this.disposed) throw Error('Disposed Timeline feed')
    if (this.running) return this
    if (this.child && (this.child.exitCode != null || this.child.signalCode != null)) {
      this.dispose()
      throw Error('Interpreter exited')
    }
    this.running = true
    const tick = () => {
      this.poll('transport')
      this.poll('tracks')
    }
    this.timer = timers.setInterval(tick,250)
    this.watchdog = timers.setInterval(() => this.expire(),50)
    tick()
    return this
  }

  stop() {
    if (!this.running) return
    this.running = false
    this.generation++
    timers.clearInterval(this.timer)
    timers.clearInterval(this.watchdog)
    this.clear('transport')
  }

  conflict() { this.dispose() }

  dispose() {
    if (this.disposed) return
    if (this.child) this.child.removeListener('exit',this.exit)
    this.disposed = true
    this.stop()
    this.listeners.clear()
  }
}
module.exports = TimelineFeed
