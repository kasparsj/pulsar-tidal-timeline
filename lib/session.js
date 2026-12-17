'use strict'
const Feed = require('./timeline-feed')

class Session {
  constructor(deliver) {
    this.deliver = deliver
  }

  // Selection is an explicit replacement. An old owner's release cannot
  // disconnect the new interpreter, even if a PID has been reused.
  select(selection) {
    if (!this.deliver) throw Error('Timeline is inactive')
    this.clear()
    const {child} = selection
    if (!child || typeof child.once !== 'function' || typeof child.removeListener !== 'function')
      throw Error('Interpreter exit source required')
    const feed = this.feed = new Feed(selection)
    const release = () => {
      if (this.feed === feed) this.clear()
    }
    this.release = release
    child.once('exit', release)
    try {
      this.unsubscribe = feed.subscribe(value => {
        if (this.feed === feed) this.deliver(value)
      })
      feed.start()
    } catch (error) {
      release()
      throw error
    }
    return {dispose:release}
  }

  clear() {
    const feed = this.feed
    if (!feed) return
    this.feed = null
    feed.child.removeListener('exit',this.release)
    if (this.unsubscribe) this.unsubscribe()
    this.release = this.unsubscribe = null
    feed.conflict()
    this.deliver({transport:null,tracks:[]})
  }

  dispose() {
    this.clear()
    this.deliver = null
  }
}
module.exports = Session
