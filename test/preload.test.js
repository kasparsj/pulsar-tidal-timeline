'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const {EventEmitter} = require('events')
const {PassThrough} = require('stream')
const {createHash} = require('crypto')
const Preload = require('../lib/preload')

function subscribe(emitter, name, fn) {
  emitter.on(name,fn)
  return {dispose:() => emitter.off(name,fn)}
}

function editor(file, text) {
  const events = new EventEmitter()
  return {
    getPath:() => file, getText:() => text,
    onDidChange:fn => subscribe(events,'change',fn),
    onDidChangePath:fn => subscribe(events,'path',fn),
    onDidDestroy:fn => subscribe(events,'destroy',fn),
    edit(value) {text=value; events.emit('change')},
    rename(value) {file=value; events.emit('path')},
    events
  }
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'preload-test-'))
  const setupPath = path.join(root,'00-setup.tidal')
  const helperPath = path.join(root,'helper.hs')
  fs.writeFileSync(setupPath,'let a = 1')
  fs.writeFileSync(helperPath,'fixed helper')
  const score = editor(path.join(root,'02.tidal'),'d1 $ s "bd"')
  const events = new EventEmitter(), editors = [score], workers = [], notifications = []
  let active = score
  const settings = {'tidal-timeline.arrangementStart':0,'tidal-timeline.arrangementCycles':160}
  const host = {
    workspace:{
      getActiveTextEditor:() => active, getTextEditors:() => editors,
      onDidChangeActiveTextEditor:fn => subscribe(events,'active',fn),
      observeTextEditors(fn) {
        editors.forEach(fn)
        return subscribe(events,'open',fn)
      }
    },
    config:{get:key => settings[key], onDidChange:(key,fn) => subscribe(events,key,fn)}
  }
  const preload = new Preload(host,state => notifications.push(state),{
    home:root,pins:{'helper.hs':createHash('sha256').update('fixed helper').digest('hex')},
    launch(command,args) {
      const child = new EventEmitter()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.stdin = new PassThrough()
      child.terms = []
      child.kill = signal => child.terms.push(signal)
      let input=''
      child.stdin.on('data',data => input+=data)
      const worker = {
        child, command, args, request:() => JSON.parse(input),
        finish(result = {start:0,cycles:160,tracks:{d1:[],d2:[]}}) {
          child.stdout.write(JSON.stringify(result))
          child.emit('close',0,null)
        },
        fail(message) {child.stderr.write(message); child.emit('close',1,null)}
      }
      workers.push(worker)
      return child
    }
  })
  t.after(() => {
    preload.dispose()
    // Close all mock workers to release real deadline timers.
    for (const worker of workers) worker.child.emit('close',1,null)
    fs.rmSync(root,{recursive:true})
  })
  return {preload,score,setupPath,helperPath,workers,notifications,
    activate(item) {active=item; events.emit('active')},
    open(file,text) {
      const item=editor(file,text)
      editors.push(item)
      events.emit('open',item)
      return item
    },
    set(key,value) {settings['tidal-timeline.'+key]=value; events.emit('tidal-timeline.'+key)},
    events
  }
}

test('captures unsaved score and setup, caches immutable full results and reuses without a worker', t => {
  const f = fixture(t)
  const setup = f.open(f.setupPath,'let a = 2')
  f.score.edit('d1 $ s "sn"')
  f.preload.preload()
  assert.equal(f.preload.getArrangement().status,'loading')
  const worker=f.workers[0]
  assert.deepEqual(worker.request(),{source:'d1 $ s "sn"',setup:'let a = 2',start:0,cycles:160})
  assert.equal(worker.command,'python3')
  assert.deepEqual(worker.args.slice(0,3),['-I','-S','-B'])
  worker.finish()
  const loaded=f.preload.getArrangement()
  assert.equal(loaded.status,'loaded')
  assert.deepEqual(loaded.result.tracks,{d1:[],d2:[]})
  assert.throws(() => loaded.result.tracks.d1.push({}))
  f.preload.preload()
  assert.equal(f.preload.getArrangement().reused,true)
  assert.equal(f.workers.length,1)
  setup.edit('let a = 3')
  assert.equal(f.preload.getArrangement().status,'stale')
  assert.equal(f.preload.getArrangement().result,undefined)
})

test('in-flight replacement cancels then drains old worker, stale completions cannot replace latest state', t => {
  const f=fixture(t)
  f.preload.preload()
  f.preload.preload()
  assert.equal(f.workers.length,1)
  f.score.edit('d1 $ s "hh"')
  assert.deepEqual(f.workers[0].child.terms,['SIGTERM'])
  assert.equal(f.preload.getArrangement().status,'stale')
  f.preload.preload()
  assert.equal(f.workers.length,1)
  f.score.edit('d1 $ s "cp"')
  f.preload.preload()
  f.workers[0].finish()
  assert.equal(f.workers.length,2)
  assert.equal(f.workers[1].request().source,'d1 $ s "cp"')
  assert.equal(f.preload.getArrangement().status,'loading')
  f.workers[1].finish()
  assert.equal(f.preload.getArrangement().status,'loaded')
  f.preload.cancel()
  assert.equal(f.preload.getArrangement().status,'loaded')
})

test('preserves the full rendered arrangement on direct lane edits, shared edits and undo', t => {
  const f = fixture(t)
  const source = 'let shake = s "sh"\ndo\n  d1 $ s "bd"\n  d2 shake\n'
  f.score.edit(source)
  f.preload.preload()
  f.workers[0].finish()
  const result = f.preload.getArrangement().result
  const changed = source.replace('d2 shake','d2 $ shake # pan "0.4 0.6"')
  f.score.edit(changed)
  assert.equal(f.preload.getArrangement().status,'edited')
  assert.equal(f.preload.getArrangement().result,result)
  assert.deepEqual(f.preload.getArrangement().edited,['d2'])
  assert.ok(Object.isFrozen(f.preload.getArrangement().edited))
  assert.equal(f.workers.length,1)
  f.score.edit(changed.replace('"sh"','"cp"'))
  assert.deepEqual(f.preload.getArrangement().edited,['d1','d2'])
  f.score.edit(source)
  assert.equal(f.preload.getArrangement().status,'loaded')
  assert.equal(f.preload.getArrangement().result,result)
  f.score.edit(changed)
  f.preload.preload()
  assert.equal(f.workers.length,2)
  assert.equal(f.workers[1].request().source,changed)
  f.workers[1].finish()
  assert.equal(f.preload.getArrangement().status,'loaded')
  assert.notEqual(f.preload.getArrangement().result,result)
})

test('ambiguous edits mark all rendered lanes; an editor identity change clears the snapshot', t => {
  const f = fixture(t)
  const source = 'do\n  d1 $ s "bd"\n  d2 $ s "hh"'
  f.score.edit(source)
  f.preload.preload()
  f.workers[0].finish()
  f.score.edit(source.replace('d2 $','d2 $ ('))
  assert.deepEqual(f.preload.getArrangement().edited,['d1','d2'])
  f.score.edit(source.replace('  d2','    d2'))
  assert.deepEqual(f.preload.getArrangement().edited,['d1','d2'])
  const duplicate = f.open(f.score.getPath(),source)
  f.activate(duplicate)
  assert.equal(f.preload.getArrangement().status,'stale')
  assert.equal(f.preload.getArrangement().result,undefined)
})

test('disk setup and helper changes, editor path, and range invalidate cached results', t => {
  const f=fixture(t)
  f.preload.preload()
  f.workers[0].finish()
  fs.writeFileSync(f.setupPath,'let a = 3')
  assert.equal(f.preload.getArrangement().status,'stale')
  f.preload.preload()
  f.workers[1].finish()
  fs.writeFileSync(f.helperPath,'drift')
  assert.equal(f.preload.getArrangement().status,'stale')
  f.preload.preload()
  assert.match(f.preload.getArrangement().error,/helper revision/)
  fs.writeFileSync(f.helperPath,'fixed helper')
  f.preload.preload()
  f.workers[2].finish()
  f.set('arrangementStart',160)
  assert.equal(f.preload.getArrangement().status,'stale')
  f.preload.preload()
  assert.equal(f.workers[3].request().start,160)
  f.workers[3].finish({start:160,cycles:160,tracks:{d1:[]}})
  f.score.rename(path.join(path.dirname(f.setupPath),'03.tidal'))
  assert.equal(f.preload.getArrangement().status,'stale')
})

test('explicit cancel, failures and disposal clear the result and ignore late completions', t => {
  const f=fixture(t)
  f.preload.preload()
  const first=f.workers[0]
  f.preload.cancel()
  assert.deepEqual(first.child.terms,['SIGTERM'])
  assert.equal(f.preload.getArrangement().status,'cancelled')
  first.finish()
  assert.equal(f.preload.getArrangement().status,'cancelled')
  f.preload.preload()
  f.workers[1].fail('unsupported expression')
  assert.equal(f.preload.getArrangement().error,'unsupported expression')
  f.preload.preload()
  f.workers[2].finish({start:0,cycles:160,tracks:{d1:[{n:9007199254740992}]}})
  assert.match(f.preload.getArrangement().error,/precision/)
  f.preload.preload()
  const last=f.workers[3]
  f.preload.dispose()
  assert.deepEqual(last.child.terms,['SIGTERM'])
  last.finish()
  assert.equal(f.preload.getArrangement().status,'idle')
  assert.equal(f.events.eventNames().length,0)
  assert.equal(f.score.events.eventNames().length,0)
})

test('rejects dirty helpers, unsuitable active buffers and missing setup before spawning', t => {
  const f=fixture(t)
  const helper=f.open(f.helperPath,'changed helper')
  f.preload.preload()
  assert.match(f.preload.getArrangement().error,/helper revision/)
  helper.edit('fixed helper')
  f.activate(helper)
  f.preload.preload()
  assert.match(f.preload.getArrangement().error,/named .tidal/)
  f.activate(f.score)
  fs.unlinkSync(f.setupPath)
  f.preload.preload()
  assert.equal(f.preload.getArrangement().status,'error')
  assert.equal(f.workers.length,0)
})

test('file aliases preserve unsaved setup and reject helper edits during load and reuse', t => {
  const f = fixture(t)
  const alias = f.setupPath + '.alias'
  fs.linkSync(f.setupPath, alias)
  const setup = f.open(alias, 'let a = 2')
  f.preload.preload()
  assert.equal(f.workers[0].request().setup,'let a = 2')
  setup.edit('let a = 3')
  f.workers[0].finish()
  assert.equal(f.preload.getArrangement().status,'stale')
  f.preload.preload()
  f.workers[1].finish()
  fs.symlinkSync(f.helperPath, f.helperPath + '.alias')
  const helper = f.open(f.helperPath + '.alias','fixed helper')
  helper.edit('changed helper')
  assert.equal(f.preload.getArrangement().status,'stale')
  f.preload.preload()
  assert.match(f.preload.getArrangement().error,/helper revision/)
})

test('an unresponsive supervisor fails the queued request and cannot publish late', async t => {
  const f = fixture(t)
  f.preload.preload()
  const old = f.workers[0]
  f.score.edit('d1 z')
  f.preload.preload()
  await new Promise(resolve => setTimeout(resolve, 2100))
  assert.match(f.preload.getArrangement().error, /did not stop/)
  f.preload.preload()
  assert.equal(f.preload.getArrangement().status,'error')
  assert.equal(f.workers.length,1)
  old.finish()
  assert.equal(f.preload.getArrangement().status,'error')
  f.preload.preload()
  assert.equal(f.workers.length,2)
})
