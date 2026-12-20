'use strict'
const launch = require('./launch')

// A renderer keeps one attempt per GHCi even across package deactivation or
// reload. A pending attempt belongs to the child, never to the disposed panel.
const key = Symbol.for('tidal-timeline.associations.v1')
const records = globalThis[key] || (globalThis[key] = new WeakMap())

class Association {
  constructor(service,report,ops=launch) {
    this.service=service
    this.report=report
    this.ops=ops
    this.enabled=false
    this.disposed=false
  }

  configure(enabled) {
    this.enabled=enabled===true
    this.tick()
  }

  reset() {
    this.lease?.dispose()
    this.lease=this.launch=this.token=null
  }

  explicit(selection) {
    const target=this.ops.current()
    if (this.child || (target && (this.enabled || records.has(target.child))))
      throw Error('Automatic Timeline ownership is reserved')
    return this.service.select(selection)
  }

  conflict() {
    const target=this.ops.current()
    if (target && (this.enabled || records.has(target.child))) {
      const record=records.get(target.child) || {}
      record.conflict=true
      records.set(target.child,record)
      record.controller?.abort()
    }
    this.reset()
    this.report('Conflict','Timeline ownership conflict; boot a fresh interpreter to recover')
  }

  async enableSession() {
    const target=this.ops.current()
    if (!target || this.disposed) throw Error('Boot Tidal first.')
    // Reserve just this interpreter. Never persist an Auto-Start preference.
    this.tick(target.child)
    const record=records.get(target.child)
    if (!record) throw Error('Tidal session changed.')
    if (record.binding) throw Error('Session binding is already in progress.')
    if (record.bindingFailed) throw Error('Boot a fresh interpreter before attempting to bind again.')
    record.binding=true
    const assertOwner=()=>{
      const now=this.ops.current()
      if (this.disposed || record.conflict || this.child!==target.child ||
          now?.child!==target.child || now.ghci!==target.ghci || records.get(target.child)!==record)
        throw Error('Timeline no longer owns this interpreter.')
    }
    try {
      await record.promise
      assertOwner()
      if (!record.launch) throw Error(record.error || 'Timeline could not attach.')
      const token=await this.ops.selection(record.launch)
      assertOwner()
      try {
        await this.ops.enableSession(record.launch,token,assertOwner)
      } catch(error) {
        record.bindingFailed=true
        throw error
      }
      this.tick()
    } finally { record.binding=false }
  }

  tick(requestedChild) {
    if (this.disposed) return
    const target=this.ops.current()
    const child=target?.child
    const record=child && records.get(child)
    // Without Auto-Start only an explicit request may reserve a new child.
    const owned=(this.enabled || record || (requestedChild && child===requestedChild)) ? child : null
    if (this.child!==owned) {
      this.reset()
      if (owned) this.service.clear()
      this.child=owned
      this.report(owned?'Connecting':'Offline')
    }
    if (owned) {
      if (!record) {
        const pending={controller:new AbortController()}
        records.set(child,pending)
        // Reserve before queuing any commands. No retry on this child even
        // after failure because GHCi may have accepted part of the batch.
        const assertReserved=()=>{
          if (records.get(child)!==pending || pending.conflict)
            throw Error('Timeline ownership conflict')
        }
        pending.promise=this.ops.attach(target,assertReserved,pending.controller.signal).then(result=>{
          pending.launch=result
        },error=>{
          pending.error=error.message
        }).finally(()=>{
          pending.promise=pending.controller=null
          if (!this.disposed) this.tick()
        })
        this.report('Connecting')
      } else if (record.conflict) {
        this.reset()
        this.report('Conflict','Timeline ownership conflict; boot a fresh interpreter to recover')
      } else if (record.error) {
        this.reset()
        this.report('Unverified',record.error)
      } else if (record.launch && !this.selectionPending) {
        this.launch=record.launch
        const current=()=>!this.disposed && !record.conflict &&
          this.child===child && this.ops.current()?.child===child && this.launch===record.launch
        this.selectionPending=true
        Promise.resolve().then(()=>this.ops.selection(record.launch)).then(session=>{
          if (!current()) return
          if (session!==this.token || !this.service.feed) {
            this.lease?.dispose()
            this.token=session
            this.lease=this.service.select({root:this.launch.root,pid:this.launch.pid,session,child})
            this.report('Connected')
          }
        }).catch(error=>{
          if (!current()) return
          this.lease?.dispose()
          this.lease=this.token=null
          if (error.code==='ENOENT') this.report('Stopped')
          else this.report('Unverified',error.message)
        }).finally(()=>{this.selectionPending=false})
      }
    }
    if ((this.enabled || owned) && !this.timer) this.timer=setInterval(()=>this.tick(),500)
    else if (!this.enabled && !owned && this.timer) {
      clearInterval(this.timer)
      this.timer=null
    }
  }

  dispose() {
    this.disposed=true
    clearInterval(this.timer)
    this.timer=null
    this.reset()
  }
}

module.exports=Association
