'use strict'
const Session = require('./session')
const View = require('./view')
const ClockLink = require('./clock-link')
const {Association} = require('./launch')
const {Setup,verify} = require('./setup')
const options = () => Object.fromEntries(Object.keys(require('../package.json').configSchema)
  .map(k=>[k,atom.config.get('tidal-timeline.'+k)]))
const describe = o => o.profile==='Silent' ? 'Silent' :
  `SuperDirt ${o.destination}:${o.port}, ${o.latency} s latency`

module.exports = {
  activate(state = {}) {
    if (this.panel) return
    const view = this.view = new View(state.length)
    const panel = this.panel = atom.workspace.addBottomPanel({item:view.element, visible:false})
    this.session = new Session(value => {
      const feed = this.session?.feed
      if (feed?.lastError) this.lastError = feed.lastError
      if (feed && !value.transport) view.status(feed.losses ? 'Expired' : 'Connecting')
      this.clockLink.receive(value)
    })
    this.association = new Association(this.session,state=>{
      if (state==='Unverified' || state==='Conflict') this.lastError=state+' launch'
      view.status(state)
    })
    this.clockLink = new ClockLink(view,this.association)
    const setup = this.setup = new Setup()
    const command = action => () => {
      this.operation = Promise.resolve().then(action).then(message=>{
        atom.notifications.addSuccess('Tidal Timeline',{description:message})
        return true
      },error=>{
        this.lastError = error.code ? 'Setup filesystem or process error: '+error.code : error.message
        if (!this.session?.feed) view.status('Setup error')
        atom.notifications.addError('Tidal Timeline',{description:this.lastError})
        return false
      })
    }
    // Recheck deadlines before painting after sleep, even if the timer
    // queue hasn't run yet. expire only inspects in-memory deadlines.
    view.checkExpiry = () => {
      this.session?.feed?.expire()
      if (this.clockLink.source) this.clockLink.refresh()
    }
    this.visibility = panel.onDidChangeVisible(visible => view.show(visible))
    this.commands = atom.commands.add('atom-workspace', {
      'tidal-timeline:setup': command(async()=>{
        const values = options()
        await setup.prepare(values)
        if (!this.session?.feed) view.status('Offline')
        return `Verified ${describe(values)}, ${values.beatsPerCycle} beats/cycle. Choose Select Boot to use it in a fresh window.`
      }),
      'tidal-timeline:select-boot': command(()=>{
        const values = options()
        setup.select(values)
        return `${describe(values)} selected. Open a fresh Pulsar window before booting Tidal.`
      }),
      'tidal-timeline:restore-boot': command(()=>{
        setup.restoreBoot()
        return 'Previous paths restored. Open a fresh window before booting Tidal.'
      }),
      'tidal-timeline:remove': command(()=>{
        setup.remove()
        return 'Removed verified setup files. Open a fresh window before booting Tidal.'
      }),
      'tidal-timeline:diagnostics': command(()=>this.diagnostics()),
      'tidal-timeline:show': () => panel.show(),
      'tidal-timeline:hide': () => panel.hide(),
      'tidal-timeline:toggle': () => panel.isVisible() ? panel.hide() : panel.show()
    })
    if (state.visible) panel.show()
  },
  diagnostics() {
    const boot = atom.config.get('tidalcycles.bootTidalPath')
    const dir = this.setup.dir || (boot && require('path').dirname(boot))
    let versions = 'No verified build'
    try {
      if (dir && require('path').dirname(dir)===this.setup.root) {
        const info = verify(dir)
        versions = `GHCi ${info.compiler}, object code, ${info.ids.join(', ')}`
      }
    } catch { versions = 'Build incomplete or changed. Run Setup.' }
    const feed = this.session.feed
    const snapshot = feed?.snapshot
    const age = name=>{
      const sample = feed?.channels[name].last
      return sample ? `${Date.now()-sample.sampledAt} ms` : 'unavailable'
    }
    const editor = atom.packages.getLoadedPackage('tidalcycles')?.metadata.version || 'not loaded'
    return [`tidalcycles ${editor} · ${versions}`,`Boot: ${boot||'default'}`,
      `Interpreter PID: ${this.association.launch?.pid||'unverified'}`,
      `Transport source: ${this.clockLink.reason || 'Standalone'}`,
      `Native transport age: ${age('transport')} · Tracks age: ${age('tracks')}`,
      `Clock age: ${this.clockLink.source ? Date.now()-this.clockLink.source.sampledAt+' ms' : 'not selected'}`,
      `Rows: ${snapshot?.tracks.length||0} · Last error: ${this.lastError||'none'}`]
      .join('\n').replace(/p-\d+-[a-f0-9]{32}/gi,'[private]')
  },
  consumeClock(api) { return this.clockLink.consume(api) },
  provideTimeline() {
    const owner = this.session
    return {
      select: selection => {
        if (this.session !== owner) throw Error('Timeline is inactive')
        return this.association.explicit(selection)
      },
      conflict: () => {
        if (this.session === owner) this.association?.conflict()
        owner.clear()
      }
    }
  },
  serialize() {
    if (this.panel) return {visible:this.panel.isVisible(),length:this.view.localLength ?? this.view.length}
  },
  deactivate() {
    if (!this.panel) return
    this.commands.dispose()
    this.visibility.dispose()
    this.association.dispose()
    this.session.dispose()
    this.clockLink.dispose()
    this.association = this.clockLink = null
    this.view.show(false)
    this.panel.destroy()
    this.panel = this.view = this.session = this.visibility = this.commands = null
  }
}
