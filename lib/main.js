'use strict'
const controls = require('./controls')
const Session = require('./session')
const View = require('./view')
const ClockLink = require('./clock-link')
const Association = require('./association')
const autoStartKey='tidal-timeline.startOnBoot'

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
    this.association = new Association(this.session,(state,error)=>{
      if (error) this.lastError=error
      else if (['Connected','Offline','Connecting','Stopped'].includes(state)) this.lastError=null
      view.status(state)
    })
    this.clockLink = new ClockLink(view,this.association)
    this.controls = controls()
    this.autoStart = atom.config.observe(autoStartKey,enabled=>this.association.configure(enabled))
    // Recheck deadlines before painting after sleep, even if the timer
    // queue hasn't run yet. expire only inspects in-memory deadlines.
    view.checkExpiry = () => {
      this.session?.feed?.expire()
      if (this.clockLink.source) this.clockLink.refresh()
    }
    this.visibility = panel.onDidChangeVisible(visible => view.show(visible))
    this.commands = atom.commands.add('atom-workspace', {
      'tidal-timeline:enable-for-this-session': async () => {
        const owner=this.association
        if (atom.confirm({
          message:'Enable experimental Timeline writers for this Tidal session?',
          detailedMessage:'This replaces d1–d16 for future evaluations, including custom writers. Preview can delay playback. Use for rehearsal only. No music will be replayed.',
          buttons:['Enable for This Session','Cancel'],cancelId:1,defaultId:1
        })!==0) return
        try {
          await owner.enableSession()
          if (owner===this.association) {
            panel.show()
            atom.notifications.addInfo('Timeline enabled for new d1–d16 evaluations in this session.')
          }
        } catch(error) {
          atom.notifications.addWarning('Timeline could not confirm session binding.',{
            description:error.message+' Check Diagnostics. If the result is uncertain, boot a fresh interpreter. Do not replay cues.'
          })
        }
      },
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
  diagnostics() {
    const boot=atom.config.get('tidalcycles.bootTidalPath')
    const enabled=atom.config.get(autoStartKey)===true
    const versions=this.association.launch?'GHCi 9.6.7 and Tidal packages verified':'Interpreter attachment unverified'
    const feed = this.session.feed
    const snapshot = feed?.snapshot
    const age = name=>{
      const sample = feed?.channels[name].last
      return sample ? `${Date.now()-sample.sampledAt} ms` : 'unavailable'
    }
    const editor = atom.packages.getLoadedPackage('tidalcycles')?.metadata.version || 'not loaded'
    return [`Auto-Start: ${enabled?'enabled':'disabled'} · tidalcycles ${editor} · ${versions}`,`Boot: ${boot||'default'}`,
      `Interpreter PID: ${this.association.launch?.pid||'unverified'}`,
      `Experimental d1–d16 approval: ${this.association.token && this.association.launch?.boundToken===this.association.token?'confirmed for this session':'not confirmed'}`,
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
    if (this.panel) return {visible:this.panel.isVisible(),length:this.view.localLength ?? this.view.length}
  },
  deactivate() {
    if (!this.panel) return
    this.autoStart.dispose()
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
