'use strict'
const assert = require('assert').strict
const fs = require('fs')
const path = require('path')
const {dispatch, delay, spec} = require('./panel')

async function until(check, label) {
  const end = Date.now() + 35000
  while (!check()) {
    if (Date.now() > end) throw Error('Timed out waiting for ' + label)
    await delay(50)
  }
}

spec('Packed offline preload', async () => {
  const root = process.env.PRELOAD_PROFILE
  assert.equal(path.dirname(root), path.resolve(__dirname, '../.omx'))
  assert.match(path.basename(root), /^preload\.[a-zA-Z0-9]{8}$/)
  assert.equal(process.env.HOME, root)
  const packed = path.join(root, 'package')
  assert.ok(fs.existsSync(path.join(packed,'docs/live-coding.md')))
  const tidalPkg = atom.packages.loadPackage(path.join(root,'.pulsar/packages/tidalcycles'))
  assert.equal(tidalPkg.metadata.version,'4.3.0')
  for (const [key,value] of Object.entries({
    'interpreter':'default','superDirt.autostart':false,'eventHighlighting.enable':false,
    'oscEval.enable':false,'autocomplete':false,'soundBrowser.folders':[]
  })) atom.config.set('tidalcycles.'+key,value)
  // The package intentionally defers activation until a normal command.
  // Use a non-Tidal buffer, where Eval returns before any boot or send.
  const activation = atom.packages.activatePackage(tidalPkg.name)
  const blank = await atom.workspace.open()
  assert.notEqual(blank.getGrammar().scopeName,'source.tidalcycles')
  atom.commands.dispatch(atom.views.getView(blank),'tidalcycles:eval')
  await activation
  blank.destroy()
  assert.equal(tidalPkg.mainModule.oscServers.length,0)
  atom.workspace.getBottomDock().hide()
  if (process.env.P5_MODE === 'baseline') {
    await atom.workspace.open(path.join(path.dirname(process.env.PRELOAD_SCORE), '00-setup.tidal'))
    return require('./phase5')(root,null,await atom.workspace.open(process.env.PRELOAD_SCORE))
  }
  const pkg = atom.packages.loadPackage(packed)
  await atom.packages.activatePackage(pkg.name)
  const main = pkg.mainModule
  assert.equal(main, require(path.join(packed, 'lib/main')))
  const score = process.env.PRELOAD_SCORE
  const setup = await atom.workspace.open(path.join(path.dirname(score), '00-setup.tidal'))
  const editor = await atom.workspace.open(score)
  assert.equal(editor.getGrammar().scopeName,'source.tidalcycles')
  if (process.env.P5_MODE === 'active') return require('./phase5')(root,main,editor)
  const original = editor.getText(), definitions = setup.getText()
  const state = () => main.getArrangement()
  const preload = () => assert.ok(dispatch('preload-arrangement'))
  async function load() {
    preload()
    await until(() => state().status !== 'loading', 'render')
    const {status, error, result} = state()
    assert.equal(status, 'loaded', String(error || status))
    return result
  }
  const tmp = path.join(root,'tmp')
  const workers = () => fs.readdirSync(tmp).filter(p => p.startsWith('preload-'))
  const rendering = () => workers().some(p =>
    fs.readdirSync(path.join(tmp,p)).some(dir => dir.startsWith('arrangement-')))
  const exited = child => (child.exitCode !== null || child.signalCode !== null) && !workers().length
  const expected = JSON.parse(fs.readFileSync(path.join(root,'reference.json')))
  const first = await load()
  assert.deepEqual(first, expected)
  const counts = Object.fromEntries(Object.entries(first.tracks).map(([k,v]) => [k,v.length]))
  assert.equal(Object.keys(counts).length, 10)
  assert.deepEqual(Object.keys(counts).filter(k => !counts[k]).sort(), ['d10','d4','d5','d9'])
  const isHold = event => event.whole && (
    event.whole[0][0]/event.whole[0][1] < event.part[0][0]/event.part[0][1])
  assert.equal(first.tracks.d1.filter(isHold).length,88)
  const view = main.arrangement
  const element = view.element
  const query = selector => {
    const node = element.querySelector(selector)
    assert.ok(node, 'Missing arrangement element ' + selector)
    return node
  }
  const laneLabels = () => [...element.querySelectorAll('.ta-lane')]
  const canvas = () => query('.ta-canvas')
  const scroll = query('.ta-scroll')
  const lastLaneVisible = () => {
    const lane = query('.ta-lane[data-lane=d10]').getBoundingClientRect()
    const viewport = scroll.getBoundingClientRect()
    assert.ok(lane.height > 0 && lane.top >= viewport.top + 29 &&
      lane.bottom <= viewport.top + scroll.clientHeight + 1,
      'Last lane is clipped: ' + JSON.stringify({top:lane.top,bottom:lane.bottom,
        viewportTop:viewport.top,viewportHeight:scroll.clientHeight}))
  }
  const statusText = () => query('.ta-summary').textContent
  const remote = require(path.join(process.resourcesPath,'app.asar/node_modules/@electron/remote'))
  const win = remote.getCurrentWindow()
  win.setContentSize(1160,780)
  win.showInactive()
  async function capture(name) {
    await delay(250)
    const {x,y,width,height} = element.getBoundingClientRect()
    assert.ok(width > 500 && height > 100, 'Missing arrangement screenshot bounds')
    const image = await win.webContents.capturePage({
      x:Math.floor(x),y:Math.floor(y),width:Math.floor(width),height:Math.floor(height)
    })
    assert.ok(!image.isEmpty(), 'Empty arrangement screenshot')
    fs.writeFileSync(path.join(process.env.PRELOAD_CAPTURE,name + '.png'),image.toPNG())
  }
  const clickHit = hit => {
    const rect = canvas().getBoundingClientRect()
    canvas().dispatchEvent(new MouseEvent('click',{
      bubbles:true,clientX:rect.x + hit.x + hit.w/2,clientY:rect.y + hit.y + hit.h/2
    }))
  }
  const sourceRow = original.split('\n').findIndex(line => /^\s*d2 pulseShake$/.test(line))
  assert.equal(sourceRow, 13)
  assert.ok(view.panel.isVisible())
  query('.ta-fit-span').click()
  query('.ta-fit-tracks').click()
  await until(() => laneLabels().length === 10 && view.hits.length > 0, 'overview lanes and events')
  assert.deepEqual(laneLabels().map(node => node.dataset.lane),
    Array.from({length:10},(_,i) => 'd' + (i+1)))
  lastLaneVisible()
  assert.equal(view.tracks.find(track => track.lane === 'd1').events
    .filter(event => event.kind === 'held').length,88)
  for (const lane of ['d4','d5','d9','d10'])
    assert.match(query('.ta-lane[data-lane='+lane+']').textContent,/rest/i)
  assert.match(query('.ta-lane[data-lane=d2]').textContent,/rolandtr808.*sh/i)
  await capture('overview')
  for (let i=0;i<5;i++) query('.ta-zoom-in').click()
  await until(() => scroll.scrollWidth > scroll.clientWidth, 'zoomed scrolling surface')
  scroll.scrollLeft = Math.floor((scroll.scrollWidth-scroll.clientWidth)*0.31)
  await delay(250)
  assert.ok(scroll.scrollLeft > 0)
  let d2Hit = view.hits.find(hit => hit.lane === 'd2' && hit.x >= 0 &&
    hit.x+hit.w <= canvas().getBoundingClientRect().width)
  assert.ok(d2Hit, 'No visible d2 event after scrolling')
  editor.setCursorBufferPosition([0,0])
  clickHit(d2Hit)
  assert.equal(editor.getCursorBufferPosition().row,sourceRow)
  await capture('detail')
  win.setContentSize(820,680)
  await delay(250)
  query('.ta-fit-span').click()
  query('.ta-fit-tracks').click()
  await delay(250)
  assert.ok(element.getBoundingClientRect().width <= 820)
  assert.equal(scroll.scrollLeft,0)
  assert.equal(laneLabels().length,10)
  lastLaneVisible()
  const range = query('.ta-height input[type=range]')
  const previousHeight = scroll.clientHeight
  const previousHeightSetting = range.value
  range.value = '260'
  range.dispatchEvent(new Event('input',{bubbles:true}))
  await until(() => scroll.clientHeight < previousHeight, 'height adjustment')
  query('.ta-expand-tracks').click()
  await until(() => scroll.scrollHeight > scroll.clientHeight, 'expanded track scrolling')
  const labels = query('.ta-labels')
  const lastLane = query('.ta-lane[data-lane=d10]')
  lastLane.focus()
  await delay(250)
  assert.equal(document.activeElement,lastLane)
  assert.ok(scroll.scrollTop > 0)
  assert.equal(labels.scrollTop,0)
  lastLaneVisible()
  const firstLane = query('.ta-lane[data-lane=d1]')
  firstLane.focus()
  await delay(250)
  assert.equal(document.activeElement,firstLane)
  assert.equal(scroll.scrollTop,0)
  assert.equal(labels.scrollTop,0)
  const firstBounds = firstLane.getBoundingClientRect()
  assert.ok(Math.abs(firstBounds.top - (scroll.getBoundingClientRect().top + 30)) <= 1)
  assert.ok(view.hits.some(hit => hit.lane==='d1' && hit.y >= 30 && hit.y < 30 + view.rowHeight))

  range.value = previousHeightSetting
  range.dispatchEvent(new Event('input',{bubbles:true}))
  query('.ta-fit-tracks').click()
  await delay(250)
  assert.equal(scroll.scrollTop,0)
  lastLaneVisible()
  win.setContentSize(1160,780)
  await delay(250)
  await load()
  assert.ok(state().reused)
  d2Hit = view.hits.find(hit => hit.lane === 'd2')
  assert.ok(d2Hit)
  query('.ta-close').click()
  editor.setText(original + '\n')
  assert.equal(state().status,'edited')
  editor.setText(original)
  assert.equal(state().status,'loaded')
  assert.ok(!view.panel.isVisible())
  await load()
  assert.ok(view.panel.isVisible())
  await require('./silent-clock')(root,main,async exercise=>{
    const head = query('.ta-playhead')
    await until(()=>!head.hidden,'live Clock')
    assert.equal(main.preload.session,tidalPkg.mainModule.repl.ghci)
    const initial = head.style.left
    await until(()=>head.style.left!==initial,'moving playhead')
    const evaluate = (cmd='eval') => {
      const expected = editor.getSelectedText() || editor.lineTextForBufferRow(editor.getCursorBufferPosition().row)
      exercise.takeWrites()
      assert.ok(atom.commands.dispatch(atom.views.getView(editor),'tidalcycles:'+cmd))
      assert.deepEqual(exercise.takeWrites(),[':{',...expected.split('\n'),':}'])
    }
    const select = (from,to) => {
      const buf = editor.getBuffer()
      editor.setSelectedBufferRange([buf.positionForCharacterIndex(from),buf.positionForCharacterIndex(to)])
    }
    const selectText = text => {
      const from = editor.getText().indexOf(text)
      assert.ok(from>=0,'Missing evaluation text')
      select(from,from+text.length)
    }
    const replace = (before,after) => {
      assert.ok(editor.getText().includes(before))
      editor.setText(editor.getText().replace(before,after))
    }
    const refresh = async previous => {
      await until(()=>!state().refreshing && (state().error || state().result!==previous),'automatic refresh')
      assert.ok(!state().error,state().error)
      assert.equal(state().result.cycles,160)
      assert.equal(Object.keys(state().result.tracks).length,10)
      assert.match(element.textContent,/playback unverified/i)
      return state().result
    }
    const sameExcept = (before,after,lanes) => {
      for (const lane of Object.keys(before.tracks))
        if(!lanes.includes(lane))assert.deepEqual(after.tracks[lane],before.tracks[lane],lane)
    }
    const values = (result,lane,param) =>
      [...new Set(result.tracks[lane].map(e=>e.controls[param][1]))].sort()
    const baseD2 = '  d2 pulseShake'
    const panD2 = '  d2 $ pulseShake # pan "0.4 0.6"'
    const baseKick = original.slice(original.indexOf('  d1 $'),original.indexOf('    -- # shape'))
    const kick = '  d1 $ s "bd*2"\n'
    replace(baseD2,panD2)
    // An unrelated kick edit is deliberately left unsubmitted.
    replace(baseKick,kick)
    editor.setCursorBufferPosition([0,0])
    clickHit(d2Hit)
    assert.equal(editor.getCursorBufferPosition().row,0)
    assert.equal(state().status,'edited')
    assert.equal(state().result,first)
    await capture('edited')
    query('.ta-zoom-in').click()
    query('.ta-zoom-in').click()
    query('.ta-expand-tracks').click()
    scroll.scrollLeft = 250
    scroll.scrollTop = 90
    await delay(250)
    const viewport = [view.zoom,scroll.scrollLeft,scroll.scrollTop]
    editor.setCursorBufferPosition([sourceRow,5])
    evaluate()
    const pan = await refresh(first)
    assert.deepEqual(values(pan,'d2','pan'),[0.4,0.6])
    sameExcept(first,pan,['d2'])
    assert.deepEqual([view.zoom,scroll.scrollLeft,scroll.scrollTop],viewport)
    assert.ok(!head.hidden)
    scroll.scrollTop = 0
    query('.ta-zoom-in').click()
    await delay(250)
    const panHit = () => view.hits.find(hit=>hit.lane==='d2' && hit.event?.controls?.pan &&
      hit.x>=0 && hit.x+hit.w<=canvas().getBoundingClientRect().width &&
      hit.y>=30 && hit.y+hit.h<=canvas().getBoundingClientRect().height)
    await until(panHit,'visible d2 pan event')
    const hit = panHit(), rect = canvas().getBoundingClientRect()
    canvas().dispatchEvent(new MouseEvent('mousemove',{
      bubbles:true,clientX:rect.x+hit.x+hit.w/2,clientY:rect.y+hit.y+hit.h/2
    }))
    assert.match(query('.ta-detail').textContent,/pan[^0-9]*0\.[46]/i)
    await capture('auto-pan')
    // Exact multiline selection within do; use a continuation line.
    const multilineKick = '  d1 $ s "bd*2"\n    # gain 0.8\n'
    replace(kick,multilineKick)
    selectText(multilineKick.trimEnd())
    evaluate('eval-multi-line')
    const kicked = await refresh(pan)
    assert.equal(kicked.tracks.d1.length,320)
    assert.notDeepEqual(kicked.tracks.d1,first.tracks.d1)
    sameExcept(pan,kicked,['d1'])
    assert.deepEqual(state().edited || [],[])
    await capture('auto-kick')
    // Select only the shared definition and verify dependent lanes.
    const shared = editor.getText().slice(editor.getText().indexOf('let pulseShake'),editor.getText().indexOf('\n\nresetCycles'))
    const changedShared = shared.replace('hpf 3800','hpf 3900')
    assert.notEqual(changedShared,shared)
    replace(shared,changedShared)
    selectText(changedShared)
    evaluate('eval-multi-line')
    const sharedResult = await refresh(kicked)
    assert.deepEqual(values(sharedResult,'d2','hcutoff'),[3900])
    sameExcept(kicked,sharedResult,['d2'])
    await capture('auto-shared')
    // Two pending genuine submissions with overlapping keys. The first
    // provides two lanes, the second supersedes only d1.
    const nextPan = panD2.replace('0.4 0.6','0.2 0.8')
    replace(panD2,nextPan)
    const groupKick = '  d1 $ s "bd*3"\n'
    replace(multilineKick,groupKick)
    const groupStart = editor.getText().indexOf('\ndo\n')+1
    select(groupStart,editor.getText().indexOf(groupKick)+groupKick.trimEnd().length)
    evaluate('eval-multi-line')
    const finalKick = '  d1 $ s "bd*4"\n'
    replace(groupKick,finalKick)
    selectText(finalKick.trimEnd())
    evaluate()
    const overlapped = await refresh(sharedResult)
    assert.deepEqual(values(overlapped,'d2','pan'),[0.2,0.8])
    assert.equal(overlapped.tracks.d1.length,640)
    sameExcept(sharedResult,overlapped,['d1','d2'])
    await exercise.verifySend()
    exercise.noInterpreterErrors()
    await capture('auto-overlap')
    // Offline validation rejects unsupported source while retaining the
    // prior render, then a later ordinary Eval recovers.
    const badKick = '  d1 notDefinedPhaseFour\n'
    replace(finalKick,badKick)
    selectText(badKick.trimEnd())
    evaluate()
    await until(()=>!state().refreshing && !!state().error,'render error')
    assert.equal(state().result,overlapped)
    assert.match(element.textContent,/failed|error|unsupported|unknown/i)
    await exercise.errorSeen('notDefinedPhaseFour')
    await capture('auto-error')
    const recoveredKick = '  d1 $ s "bd"\n'
    replace(badKick,recoveredKick)
    selectText(recoveredKick.trimEnd())
    evaluate()
    const recovered = await refresh(overlapped)
    assert.equal(recovered.tracks.d1.length,160)
    sameExcept(overlapped,recovered,['d1'])
    await capture('auto-recovery')
  })
  await until(()=>query('.ta-playhead').hidden,'Clock disconnect')
  editor.setText(original)
  await require('./silent-clock')(root,main,async ()=>{
    await until(()=>!query('.ta-playhead').hidden,'Clock restart rebound')
  },false,async ()=>{
    assert.equal(main.arrangementClock.read(state().result),null)
    assert.ok(query('.ta-playhead').hidden)
    await load()
  })
  await until(()=>query('.ta-playhead').hidden,'Clock restart disconnect')
  setup.setText(definitions + '\nunsupportedSetup\n')
  assert.equal(state().status, 'stale')
  preload()
  await until(() => state().status === 'error', 'unsupported setup')
  assert.ok(state().error && !state().result)
  assert.equal(view.hits.length,0)
  assert.match(statusText(),/error|failed/i)
  setup.setText(definitions)
  editor.setText(original + '\nunsupportedScore\n')
  preload()
  await until(() => state().status === 'error', 'unsupported score')
  assert.match(state().error, /unsupported/i)
  editor.setText(original)
  atom.config.set('tidal-timeline.arrangementCycles', 8)
  assert.equal((await load()).cycles, 8)
  atom.config.set('tidal-timeline.arrangementStart', 160)
  assert.equal(state().status, 'stale')
  assert.equal((await load()).start, 160)
  // All composition checks stay offline, after the silent stream disconnects.
  const compositionCounts = {}
  for (const [file,start,cycles] of [['01',0,160],['03',0,160],['03',320,160],['04',468,44]]) {
    const current = await atom.workspace.open(path.join(path.dirname(score),file+'.tidal'))
    atom.config.set('tidal-timeline.arrangementStart',start)
    atom.config.set('tidal-timeline.arrangementCycles',cycles)
    const result = await load()
    assert.equal(result.start,start)
    assert.equal(result.cycles,cycles)
    assert.equal(Object.keys(result.tracks).length,10)
    const count = Object.values(result.tracks).flat().length
    compositionCounts[file+'@'+start] = count
    if(file==='01') {
      assert.equal(result.tracks.d10.length,128)
      assert.deepEqual(result.cues.filter(c=>c.action==='once').map(c=>c.cycle),[0,16])
    } else if(file==='03') {
      assert.equal(result.tracks.d1.length,598)
      assert.deepEqual(result.tracks.d1[0].controls.hdfrom,['VF',0])
    } else {
      assert.equal(count,76)
      assert.equal(result.cues.filter(c=>c.action==='stop' && c.cycle===480).length,9)
      assert.equal(result.cues.filter(c=>c.cycle===512).length,3)
      await until(()=>element.querySelectorAll('.ta-cue[data-cycle="512"]').length===3,'manual end cues')
      query('.ta-lane[data-lane=d8]').click()
      assert.match(current.lineTextForBufferRow(current.getCursorBufferPosition().row),/^d8 \$ slow 4/)
    }
    current.destroy()
  }
  await atom.workspace.open(score)
  atom.config.set('tidal-timeline.arrangementStart',0)
  atom.config.set('tidal-timeline.arrangementCycles',512)
  assert.ok(dispatch('preload-composition'))
  await until(()=>state().status!=='loading','composition')
  assert.equal(state().status,'loaded',String(state().error))
  const combined = state().result
  assert.equal(combined.cycles,512)
  compositionCounts.combined = Object.values(combined.tracks).flat().length
  assert.equal(compositionCounts.combined,7162)
  assert.match(statusText(),/7162 fragments · [0-9]+ onsets/)
  const ending=await atom.workspace.open(path.join(path.dirname(score),'04.tidal'))
  assert.equal(state().result,combined)
  const readClock=view.getClock
  for(const cycle of [0,160,313,315,318,322,326,328,331,336,340,344,468,480,488,504,512]){
    view.getClock=()=>cycle===512?{cueCycle:512}:{cycle}
    view.updateClock()
    const active=query('.ta-cue.ta-current')
    assert.equal(Number(active.dataset.cycle),cycle)
    const bounds=view.cueList.getBoundingClientRect()
    assert.ok(active.getBoundingClientRect().right>bounds.left && active.getBoundingClientRect().left<bounds.right)
    assert.equal(view.playhead.hidden,cycle===512)
    if(cycle===480)assert.deepEqual([...element.querySelectorAll('.ta-current')].map(n=>n.textContent),
      ['480 · Stop 1 · d3–7, d9, d10','480 · Stop 2 · d1, d2'])
  }
  view.getClock=readClock
  view.setZoom(16)
  scroll.scrollLeft=view.contentWidth*480/512-scroll.clientWidth/2
  view.paint()
  assert.equal(query('.ta-current').dataset.cycle,'480')
  ending.setText(ending.getText()+'\n')
  assert.equal(state().status,'stale')
  query('.ta-reload').click()
  await until(()=>state().status!=='loading','composition reload')
  assert.equal(state().composition,true)
  assert.equal(state().status,'loaded',state().error)
  await atom.workspace.open(score)
  ending.destroy()
  const from = e=>e.part[0][0]/e.part[0][1]
  assert.equal(combined.tracks.d8.filter(e=>from(e)>=468).length,76)
  assert.ok(combined.tracks.d1.some(e=>from(e)>=468 && from(e)<480))
  for(const [lane,events] of Object.entries(combined.tracks))
    assert.ok(events.every(e=>from(e)<(lane==='d8'?512:480)))
  atom.config.set('tidal-timeline.arrangementStart',160)
  atom.config.set('tidal-timeline.arrangementCycles',8)
  await load()
  const helper = path.join(root, 'Work2/TidalCycles/boot/Functions.hs')
  const bytes = fs.readFileSync(helper)
  assert.equal(fs.realpathSync(helper), helper)
  assert.equal(fs.statSync(helper).nlink, 1)
  fs.appendFileSync(helper, '\n')
  await until(() => /stale|changed|revision/i.test(statusText()), 'visible helper drift detection')
  assert.ok(!state().result)
  preload()
  await until(() => state().status === 'error', 'helper drift')
  fs.writeFileSync(helper, bytes)
  preload()
  await until(rendering, 'active worker')
  const cancelled = main.preload.worker.child
  assert.ok(dispatch('cancel-preload'))
  assert.equal(state().status, 'cancelled')
  assert.equal(view.hits.length,0)
  assert.match(statusText(),/cancelled/i)
  await until(() => exited(cancelled), 'cancel cleanup')
  preload()
  await until(rendering, 'worker before forced stop')
  const stalled = main.preload.worker.child
  assert.ok(stalled.kill('SIGSTOP'))
  assert.ok(dispatch('cancel-preload'))
  await until(() => exited(stalled), 'forced cleanup')
  assert.equal(stalled.signalCode, 'SIGKILL', JSON.stringify([stalled.exitCode, state().error]))
  assert.match(state().error, /did not stop/)
  preload()
  await until(rendering, 'worker before deactivation')
  const disposed = main.preload.worker.child
  await atom.packages.deactivatePackage(pkg.name)
  await until(() => exited(disposed), 'deactivation cleanup')
  assert.equal(main.arrangement,null)
  assert.ok(!element.isConnected)
  assert.ok(!dispatch('preload-arrangement'))
  fs.writeFileSync(path.join(root,'passed.json'), JSON.stringify({counts,compositionCounts,cycles:first.cycles,host:atom.getVersion()})+'\n')
}, process.env.P5_MODE ? 420000 : 240000)
