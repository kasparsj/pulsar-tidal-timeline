'use strict'
const controls = require('./controls')
const Session = require('./session')
const View = require('./view')
const ClockLink = require('./clock-link')
const Association = require('./association')
const {PanelResize} = require('./resize')
const Preload = require('./preload')
const Arrangement = require('./arrangement')
const ArrangementClock = require('./arrangement-clock')
const autoStartKey='tidal-timeline.startOnBoot'

module.exports = {
  activate(state = {}) {
    if (this.panel) return
    const view = this.view = new View(state.length, state.localWidths)
    const panel = this.panel = atom.workspace.addBottomPanel({item:view.element, visible:false})
    this.session = new Session(value => {
      const feed = this.session?.feed
      if (feed?.lastError) this.lastError = feed.lastError
      if (feed && !value.transport) view.status(feed.losses ? 'Expired' : 'Connecting')
      this.clockLink.receive(value)
    })
    this.association = new Association(this.session,(state,error)=>{
      if (error) this.lastError=error
      else if (['Connected','Offline','Connecting','Stopped'].includes(state)) this.lastError=null
      view.status(state)
    })
    this.clockLink = new ClockLink(view,this.association)
    this.resize = new PanelResize(view, state.resize, atom.views.getView(atom.workspace))
    this.controls = controls()
    this.autoStart = atom.config.observe(autoStartKey,enabled=>this.association.configure(enabled))
    // Recheck deadlines before painting after sleep, even if the timer
    // queue hasn't run yet. expire only inspects in-memory deadlines.
    view.checkExpiry = () => {
      this.session?.feed?.expire()
      if (this.clockLink.source) this.clockLink.refresh()
    }
    this.visibility = panel.onDidChangeVisible(visible => {
      view.show(visible)
      this.resize.show(visible)
    })
    this.arrangementClock = new ArrangementClock(atom, this.clockLink.providers)
    this.arrangement = new Arrangement(atom, () => this.getArrangement(),
      result => this.arrangementClock.read(result))
    this.preload = new Preload(atom, state => {
      if (state.status === 'error')
        atom.notifications.addError('Preload Arrangement failed',{description:state.error})
      else if (state.status === 'loaded')
        atom.notifications.addInfo(state.reused ? 'Arrangement reused' : 'Arrangement loaded',
          {description:`${Object.keys(state.result.tracks).length} tracks · ${state.result.cycles} cycles`})
      else if (state.status === 'cancelled')
        atom.notifications.addInfo('Arrangement preload cancelled')
    }, {onStateChange: state => this.arrangement?.update(state)})
    this.commands = atom.commands.add('atom-workspace', {
      'tidal-timeline:preload-arrangement': () => {
        this.arrangementClock.reset()
        this.preload.preload()
      },
      'tidal-timeline:preload-composition': () => {
        this.arrangementClock.reset()
        this.preload.preload(true)
      },
      'tidal-timeline:cancel-preload': () => this.preload.cancel(),
      'tidal-timeline:enable-auto-start': () => {
        atom.config.set(autoStartKey,true)
        atom.notifications.addInfo('Timeline Auto-Start enabled for current and future Tidal sessions.')
      },
      'tidal-timeline:disable-auto-start': () => {
        atom.config.set(autoStartKey,false)
        atom.notifications.addInfo('Timeline Auto-Start disabled. The current publisher remains running.')
      },
      'tidal-timeline:diagnostics': () => atom.notifications.addInfo('Tidal Timeline',{description:this.diagnostics()}),
      'tidal-timeline:show': () => panel.show(),
      'tidal-timeline:hide': () => panel.hide(),
      'tidal-timeline:toggle': () => panel.isVisible() ? panel.hide() : panel.show()
    })
    if (state.visible) panel.show()
  },
  getArrangement() { return this.preload?.getArrangement() || {status:'idle'} },
  diagnostics() {
    const boot=atom.config.get('tidalcycles.bootTidalPath')
    const enabled=atom.config.get(autoStartKey)===true
    const versions=this.association.launch?'GHCi 9.6.7 verified · Tidal and tidal-core >= 1.10.1':'Interpreter attachment unverified'
    const feed = this.session.feed
    const snapshot = feed?.snapshot
    const age = name=>{
      const sample = feed?.channels[name].last
      return sample ? `${Date.now()-sample.sampledAt} ms` : 'unavailable'
    }
    const editor = atom.packages.getLoadedPackage('tidalcycles')?.metadata.version || 'not loaded'
    return [`Auto-Start: ${enabled?'enabled':'disabled'} · tidalcycles ${editor} · ${versions}`,`Boot: ${boot||'default'}`,
      `Interpreter PID: ${this.association.launch?.pid||'unverified'}`,
      `Transport source: ${this.clockLink.reason || 'Standalone'}`,
      this.association.launch?.stderrObserved?'GHCi reported errors during detection or attachment. Current attachment proof passed; check the Tidal console for boot health.':'',
      this.clockLink.reason==='Clock stream unverified'?'To link Clock, stop and start Clock in this same interpreter.':'',
      `Native transport age: ${age('transport')} · Tracks age: ${age('tracks')}`,
      `Clock age: ${this.clockLink.source ? Date.now()-this.clockLink.source.sampledAt+' ms' : 'not selected'}`,
      `Rows: ${snapshot?.tracks.length||0} · Last error: ${this.lastError||'none'}`]
      .filter(Boolean).join('\n').replace(/p-\d+-[a-f0-9]{32}/gi,'[private]')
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
    if (this.panel) return {
      visible:this.panel.isVisible(),
      length:this.view.localLength ?? this.view.length,
      localWidths:this.view.localWidths,
      resize:this.resize.serialize()
    }
  },
  deactivate() {
    if (!this.panel) return
    this.arrangement.dispose()
    this.arrangement = this.arrangementClock = null
    this.preload.dispose()
    this.preload = null
    this.autoStart.dispose()
    this.resize.dispose()
    this.resize = null
    this.controls.dispose()
    this.controls = null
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
