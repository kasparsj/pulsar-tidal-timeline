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
  const events = new EventEmitter(), editors = [score], workers = []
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
  const sent=[]
  const repl={ghci:{},tidalSendExpression(expression,range){sent.push({expression,range})},
    eval(expression,range){this.tidalSendExpression(expression,range)}}
  host.packages={getActivePackage:name=>name==='tidalcycles'?{mainModule:{repl}}:null}
  const preload = new Preload(host,{
    home:root,pins:{'helper.hs':createHash('sha256').update('fixed helper').digest('hex')},
    launch(command,args) {
      const child = new EventEmitter()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.stdin = new PassThrough()
      child.terms = []
      let busy=false
      child.kill = signal => {
        child.terms.push(signal)
        if(!busy)child.emit('close',null,signal)
      }
      child.stdin.on('data',input=>{
        busy=true
        workers.push({
          child, command, args, request:() => JSON.parse(input),
          finish(result = {start:0,cycles:160,tracks:{d1:[],d2:[]}}) {
            busy=false
            if(child.terms.length)child.emit('close',0,null)
            else child.stdout.write(JSON.stringify(result)+'\n')
          },
          fail(message) {child.stderr.write(message); child.emit('close',1,null)}
        })
      })
      return child
    }
  })
  t.after(() => {
    preload.dispose()
    // Close all mock workers to release real deadline timers.
    for (const worker of workers) worker.child.emit('close',1,null)
    fs.rmSync(root,{recursive:true})
  })
  return {preload,score,setupPath,helperPath,workers,repl,sent,
    eval(expression){repl.eval(expression,{start:{row:0,column:0},end:{row:0,column:expression.length}})},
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

test('ordinary Eval captures exact text, merges independent submissions, and hides obsolete completion', t=>{
  const f=fixture(t)
  const source='let shake = s "sh"\ndo\n  d1 $ s "bd"\n  d2 shake\n'
  f.score.edit(source)
  f.preload.preload()
  f.workers[0].finish()
  const first=f.preload.getArrangement().result
  f.score.edit(source.replace('d1 $ s "bd"','d1 $ s "unsubmitted"'))
  f.eval('  d2 $ shake # pan "0.4 0.6"')
  assert.match(f.workers[1].request().source,/d1 \$ s "bd"/)
  assert.match(f.workers[1].request().source,/d2 \$ shake # pan "0.4 0.6"/)
  assert.equal(f.preload.getArrangement().result,first)
  f.eval('do\n  d1 $ s "kick"\n  d2 $ shake # pan "0.1"')
  f.eval('d1 $ s "newkick"')
  f.score.edit(source) // undo while submissions render
  f.workers[1].finish()
  assert.equal(f.preload.getArrangement().result,first)
  assert.match(f.workers[2].request().source,/d2 \$ shake # pan "0.1"/)
  f.workers[2].finish()
  assert.equal(f.preload.getArrangement().result,first)
  assert.match(f.workers[3].request().source,/d1 \$ s "newkick"/)
  assert.match(f.workers[3].request().source,/d2 \$ shake # pan "0.1"/)
  f.workers[3].finish()
  assert.notEqual(f.preload.getArrangement().result,first)
  assert.equal(f.preload.getArrangement().result.tracks.d1,first.tracks.d1)
  assert.deepEqual(f.preload.getArrangement().edited,['d1','d2'])
  assert.equal(f.sent.length,3)
})

test('refresh errors retain result, preserve disjoint pending, and recover with same composition',t=>{
  const f=fixture(t)
  f.score.edit('do\n  d1 $ s "bd"\n  d2 $ s "hh"')
  f.preload.preload()
  f.workers[0].finish()
  const first=f.preload.getArrangement().result
  f.eval('d1 doesNotExist')
  f.eval('d2 $ s "cp"')
  f.workers[1].fail('unsupported expression')
  assert.equal(f.preload.getArrangement().result,first)
  assert.match(f.preload.getArrangement().error,/unsupported/)
  f.workers[2].finish()
  assert.match(f.preload.getArrangement().error,/unsupported/)
  f.eval('d1 $ s "bd"')
  assert.equal(f.preload.getArrangement().error,undefined)
  f.eval('d1 $ s "bd*2"')
  const latest=f.preload.getArrangement().result
  f.preload.cancel()
  f.workers[3].finish()
  assert.equal(f.preload.getArrangement().result,latest)
  assert.match(f.preload.getArrangement().error,/cancelled/)
  f.eval('d1 $ s "bd*3"')
  f.repl.ghci={}
  f.workers[4].finish()
  assert.equal(f.preload.getArrangement().status,'stale')
})

test('a submitted multiline shared binding changes only submitted composition',t=>{
  const f=fixture(t)
  const source='let shake = s "sh"\n  # pan 0.3\ndo\n  d1 $ s "bd"\n  d2 shake'
  f.score.edit(source)
  f.preload.preload()
  f.workers[0].finish()
  f.score.edit(source.replace('"bd"','"unsubmitted"'))
  f.eval('let shake = s "sh"\n  # pan 0.8')
  assert.match(f.workers[1].request().source,/# pan 0.8/)
  assert.match(f.workers[1].request().source,/d1 \$ s "bd"/)
  f.workers[1].finish()
  assert.equal(f.preload.getArrangement().status,'edited')
})

test('cancel after an unpublished completion keeps the displayed model and ignores stale worker',t=>{
  const f=fixture(t)
  const source='do\n  d1 $ s "bd"\n  d2 $ s "hh"'
  f.score.edit(source)
  f.preload.preload()
  f.workers[0].finish()
  const first=f.preload.getArrangement().result
  f.eval('d1 $ s "kick"')
  f.eval('d2 $ s "cp"')
  f.workers[1].finish()
  assert.equal(f.preload.getArrangement().result,first)
  f.preload.cancel()
  f.workers[2].finish()
  assert.equal(f.preload.getArrangement().result,first)
  f.eval('d2 $ s "sn"')
  assert.match(f.workers[3].request().source,/d1 \$ s "bd"/)
  f.workers[3].finish()
})

test('same-buffer explicit preload after interpreter switch replaces stale baseline',t=>{
  const f=fixture(t)
  f.preload.preload()
  f.workers[0].finish()
  const first=f.preload.getArrangement().result
  f.repl.ghci={}
  f.preload.preload()
  assert.equal(f.preload.getArrangement().status,'loading')
  f.workers[1].finish()
  assert.notEqual(f.preload.getArrangement().result,first)
  f.eval('d1 $ s "cp"')
  f.workers[2].finish()
  assert.equal(f.preload.getArrangement().status,'edited')
})

test('disconnect and reconnect do not use the prior render as a submission baseline',t=>{
  const f=fixture(t)
  f.preload.preload()
  f.workers[0].finish()
  f.repl.ghci=null
  assert.equal(f.preload.getArrangement().status,'stale')
  f.repl.ghci={}
  f.eval('d1 $ s "cp"')
  assert.equal(f.workers.length,1)
  f.preload.preload()
  f.workers[1].finish()
  f.eval('d1 $ s "sn"')
  f.workers[2].finish()
  assert.equal(f.preload.getArrangement().status,'edited')
})

test('busy submissions use chronological shared definitions and preserve a valid lane before an invalid revision',t=>{
  const f=fixture(t)
  f.score.edit('do\n  d1 $ s "bd"\n  d2 $ s "hh"')
  f.preload.preload()
  f.workers[0].finish()
  const first=f.preload.getArrangement().result
  f.eval('d2 $ s "cp"')
  f.eval('let beat = s "bd"')
  f.eval('d1 beat')
  f.eval('let beat = s "sn"')
  f.eval('d2 $ s "sh"')
  f.eval('d2 doesNotExist')
  f.workers[1].finish()
  assert.match(f.workers[2].request().source,/let beat = s "bd"/)
  f.workers[2].finish()
  assert.match(f.workers[3].request().source,/d1 beat/)
  assert.match(f.workers[3].request().source,/let beat = s "bd"/)
  f.workers[3].finish()
  assert.match(f.workers[4].request().source,/let beat = s "sn"/)
  f.workers[4].finish()
  assert.match(f.workers[5].request().source,/d2 \$ s "sh"/)
  f.workers[5].finish()
  assert.equal(f.preload.getArrangement().result,first)
  f.workers[6].fail('invalid d2')
  assert.match(f.preload.getArrangement().error,/invalid d2/)
  assert.match(f.preload.rendered.snapshot.request.source,/d2 \$ s "sh"/)
})

test('queued Eval after cancel remains cancellable before the first worker drains',t=>{
  const f=fixture(t)
  f.preload.preload()
  f.workers[0].finish()
  const first=f.preload.getArrangement().result
  f.eval('d1 $ s "first"')
  f.preload.cancel()
  f.eval('d1 $ s "second"')
  assert.equal(f.preload.getArrangement().refreshing,true)
  f.preload.cancel()
  f.workers[1].finish()
  assert.equal(f.workers.length,2)
  assert.equal(f.preload.getArrangement().result,first)
  assert.match(f.preload.getArrangement().error,/cancelled/)
})

test('folded lane assignments, rejected duplicate statements, and dependent binding order',t=>{
  const {changesFor,merge,editedAfterSubmission}=require('../lib/submissions')
  assert.deepEqual([...changesFor('d1\n  $ s "sn"')],[['d1','d1\n  $ s "sn"']])
  assert.throws(()=>changesFor('do\n  d1 bad\n  d1 $ s "sn"'),/Duplicate/)
  const baseline='let riff = s "bd"\nd1 riff'
  const updated=merge(baseline,changesFor('let tone = s "sn"\nlet riff = tone'))
  assert.match(updated,/let tone = s "sn"\nlet riff = tone/)
  const separate=merge(merge(baseline,changesFor('let tone = s "sn"')),changesFor('let riff = tone'))
  assert.match(separate,/let tone = s "sn"\nlet riff = tone/)
  assert.deepEqual(editedAfterSubmission(updated,'let riff = tone\nlet tone = s "sn"\nd1 riff',['d1']),['d1'])
  assert.deepEqual(editedAfterSubmission(baseline,baseline+'\nsetcps nonsense',['d1']),['d1'])
})

test('observer failures remain visible and do not interrupt ordinary Eval',t=>{
  const f=fixture(t)
  f.preload.preload()
  f.workers[0].finish()
  const first=f.preload.getArrangement().result
  const getText=f.score.getText
  f.score.getText=()=>{throw Error('capture failed')}
  assert.doesNotThrow(()=>f.eval('d1 $ s "sn"'))
  assert.equal(f.sent.length,1)
  assert.match(f.preload.state.error,/capture failed/)
  f.score.getText=getText
  assert.equal(f.preload.getArrangement().result,first)
})

test('folded top-level submission replaces a lane in the initial do block',()=>{
  const {changesFor,merge}=require('../lib/submissions')
  assert.equal(merge('do\n  d1 $ s "bd"\n  d2 $ s "hh"',changesFor('d1\n  $ s "sn"')),
    'do\n  d1 $ s "sn"\n  d2 $ s "hh"')
})

test('identical evaluation drains without a pending refresh or unnecessary worker',t=>{
  const f=fixture(t)
  f.preload.preload()
  f.workers[0].finish()
  const result=f.preload.getArrangement().result
  f.eval('d1 $ s "bd"')
  assert.equal(f.preload.getArrangement().refreshing,false)
  assert.equal(f.preload.getArrangement().result,result)
  assert.equal(f.workers.length,1)
})

test('composition preload captures all four siblings and invalidates on other buffer and disk edits', t=>{
  const f=fixture(t)
  const dir=path.dirname(f.score.getPath())
  for(const name of ['01','03','04'])fs.writeFileSync(path.join(dir,name+'.tidal'),'d1 $ s "'+name+'"')
  const machine=f.open(path.join(dir,'03.tidal'),'d1 $ s "modified"')
  f.preload.preload(true)
  const request=f.workers[0].request()
  assert.deepEqual(request.scores,['d1 $ s "01"',f.score.getText(),machine.getText(),'d1 $ s "04"'])
  f.workers[0].finish({start:0,cycles:160,tracks:{d1:[]},
    cues:[{cycle:160,action:'stop',lane:'d1'}]})
  assert.equal(f.preload.getArrangement().composition,true)
  assert.ok(Object.isFrozen(f.preload.getArrangement().result.cues[0]))
  machine.edit('d1 $ s "different"')
  assert.equal(f.preload.getArrangement().status,'stale')
  f.preload.preload(true)
  f.workers[1].finish()
  fs.writeFileSync(path.join(dir,'04.tidal'),'d1 z')
  assert.equal(f.preload.getArrangement().status,'stale')
  f.preload.preload(true)
  f.workers[2].finish()
  const plan=f.preload.getArrangement().result
  f.activate(machine)
  f.eval(machine.getText())
  assert.equal(f.preload.getArrangement().submitted,true)
  assert.equal(f.preload.getArrangement().result,plan)
  f.activate(f.score)
  assert.equal(f.preload.getArrangement().result,plan)
  assert.equal(f.workers.length,3)
  f.score.edit('d1 z')
  assert.equal(f.preload.getArrangement().status,'stale')
  assert.equal(f.preload.getArrangement().composition,true)
})

test('repeated lane and mixed one-shot submissions match authored occurrence and retain other material',()=>{
  const {changesFor,merge,editedAfterSubmission}=require('../lib/submissions')
  const source='do\n  d3 z\nd8 $ s "juno"\nonce $ s "wind"\ndo\n  d8 z\n  once $ s "wind" # gain 0\n  once $ s "bugs" # gain 0'
  const edit=source.replace('d8 $ s "juno"','d8 $ s "new"').replace('once $ s "wind"','once $ s "pending"')
  const range=(start,end=start)=>({start:{row:start,column:0},end:{row:end,column:100}})
  const changed=merge(source,changesFor('d8 $ s "new"',edit,range(2)))
  assert.equal(changed,source.replace('d8 $ s "juno"','d8 $ s "new"'))
  assert.deepEqual(editedAfterSubmission(source,changed,['d3','d8']),['d8'])
  const final=edit.replace('d8 z','d8 silence').replace('bugs" # gain 0','bugs" # gain 0.1')
  const updated=merge(changed,changesFor(final.split('\n').slice(4).join('\n'), final, range(4,7)))
  assert.match(updated,/d8 \$ s "new"\nonce \$ s "wind"/)
  assert.match(updated,/do\n  d8 silence\n  once \$ s "wind" # gain 0\n  once \$ s "bugs" # gain 0.1$/)
  assert.throws(()=>changesFor('d8 $ s "new"',edit,range(5)),/Ambiguous/)
  assert.throws(()=>merge(source,changesFor('d8 z')),/Ambiguous/)
  assert.throws(()=>merge(source,changesFor('d8 $ s "new"',edit.replace('  d3 z','  d4 z'),range(2))),/structural/)
})

test('invalid manual cue data fails without publishing a partial arrangement',t=>{
  const f=fixture(t)
  f.preload.preload()
  f.workers[0].finish({start:0,cycles:160,tracks:{d1:[]},cues:[{cycle:161,action:'stop',lane:'d1'}]})
  assert.equal(f.preload.getArrangement().status,'error')
  assert.match(f.preload.getArrangement().error,/Invalid arrangement cues/)
})

test('unrelated malformed pending editor code does not prevent unique ordinary Eval',()=>{
  const {changesFor,merge}=require('../lib/submissions')
  assert.equal(merge('d1 z\nd2 z',changesFor('d1 $ s "bd"','d1 $ s "bd"\ndo\n')),'d1 $ s "bd"\nd2 z')
})

test('shared Eval preserves the score header used to identify authored cues',()=>{
  const {changesFor,merge}=require('../lib/submissions')
  const baseline='-- Example · score\nlet riff = s "bd"\nd1 riff'
  assert.equal(merge(baseline,changesFor('let riff = s "sn"')),baseline.replace('bd','sn'))
})

test('one framed renderer survives split replies and restarts after a truncated response', t=>{
  const f=fixture(t)
  f.score.edit('d1 $ s "bd"')
  f.preload.preload()
  const child=f.workers[0].child
  child.stdout.write('{"start":0,"cycles":160,')
  assert.equal(f.preload.getArrangement().status,'loading')
  child.stdout.write('"tracks":{"d1":[]}}\n')
  const valid=f.preload.getArrangement().result
  f.eval('d1 $ s "cp"')
  assert.equal(f.workers[1].child,child)
  child.stdout.write('{"start":')
  child.emit('close',1,null)
  assert.equal(f.preload.getArrangement().result,valid)
  assert.match(f.preload.getArrangement().error,/renderer exited/)
  f.eval('d1 $ s "hh"')
  assert.notEqual(f.workers[2].child,child)
  f.workers[2].finish()
  assert.equal(f.preload.getArrangement().error,undefined)
  f.preload.dispose()
  assert.deepEqual(f.workers[2].child.terms,['SIGTERM'])
})

test('failed initial preload releases the supervisor even on a complete error frame',t=>{
  const f=fixture(t)
  for(const response of [{error:'unsupported score'},{start:0,cycles:160,tracks:{d1:[{n:1e20}]}}]){
    f.preload.preload()
    const request=f.workers.at(-1)
    request.finish(response)
    assert.equal(f.preload.getArrangement().status,'error')
    assert.deepEqual(request.child.terms,['SIGTERM'])
    assert.equal(f.preload.worker,null)
  }
})

test('source rejection keeps a warm worker but malformed complete frames retire it before the queue advances',t=>{
  const f=fixture(t)
  f.score.edit('d1 $ s "bd"\nd2 $ s "hh"')
  f.preload.preload()
  f.workers[0].finish()
  const valid=f.preload.getArrangement().result
  f.eval('d1 unknown')
  f.workers[1].finish({error:'unsupported score'})
  f.eval('d1 $ s "cp"')
  assert.equal(f.workers[2].child,f.workers[0].child)
  f.eval('d2 $ s "sn"')
  f.workers[2].finish({start:1,cycles:160,tracks:{d1:[]}})
  assert.equal(f.preload.getArrangement().result,valid)
  assert.deepEqual(f.workers[2].child.terms,['SIGTERM'])
  assert.notEqual(f.workers[3].child,f.workers[2].child)
  assert.match(f.workers[3].request().source,/d1 \$ s "bd"/)
  f.workers[3].finish()
  assert.match(f.preload.getArrangement().error,/Invalid arrangement result/)
})

test('changing the authored title after Eval marks the rendered lanes edited',t=>{
  const f=fixture(t)
  const source='-- MACHINE · test\nd1 $ s "bd"'
  f.score.edit(source)
  f.preload.preload()
  f.workers[0].finish()
  f.score.edit(source.replace('bd','hh'))
  f.eval('d1 $ s "hh"')
  f.workers[1].finish()
  assert.equal(f.preload.getArrangement().status,'loaded')
  f.score.edit('d1 $ s "hh"')
  assert.equal(f.preload.getArrangement().status,'edited')
  assert.deepEqual(f.preload.getArrangement().edited,['d1','d2'])
})

test('Clock binding before the first Eval fences a replacement interpreter',t=>{
  const f=fixture(t)
  f.repl.ghci=null
  f.preload.preload()
  f.workers[0].finish()
  f.repl.ghci={}
  f.preload.bindSession(f.repl.ghci)
  f.repl.ghci={}
  f.eval('d1 $ s "cp"')
  assert.equal(f.preload.getArrangement().status,'stale')
  assert.equal(f.workers.length,1)
  assert.equal(f.sent.length,1)
})
