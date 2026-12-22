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
  const pkg = atom.packages.loadPackage(packed)
  await atom.packages.activatePackage(pkg.name)
  const main = pkg.mainModule
  assert.equal(main, require(path.join(packed, 'lib/main')))
  const score = process.env.PRELOAD_SCORE
  const setup = await atom.workspace.open(path.join(path.dirname(score), '00-setup.tidal'))
  const editor = await atom.workspace.open(score)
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
    const initial = head.style.left
    await until(()=>head.style.left!==initial,'moving playhead')
    editor.setText(original.replace('  d2 pulseShake\n','  d2 $ pulseShake # pan "0.4 0.6"\n'))
    editor.setCursorBufferPosition([0,0])
    clickHit(d2Hit)
    assert.equal(editor.getCursorBufferPosition().row,0)
    assert.equal(state().status,'edited')
    assert.deepEqual(state().edited,['d2'])
    assert.equal(state().result,first)
    assert.equal(laneLabels().length,10)
    assert.match(element.textContent,/live.*unknown/i)
    await capture('edited')
    await exercise()
    assert.equal(state().status,'edited')
    assert.equal(state().result,first)
    assert.match(element.textContent,/live.*unknown/i)
  })
  await until(()=>query('.ta-playhead').hidden,'Clock disconnect')
  const panText = editor.getText()
  editor.setText(panText.replace('hpf 3800','hpf 3900'))
  assert.equal(state().edited.length,10)
  await capture('shared')
  editor.setText(panText)
  const edited = await load()
  assert.deepEqual([...new Set(edited.tracks.d2.map(e => e.controls.pan[1]))].sort(), [0.4,0.6])
  for(const lane of Object.keys(first.tracks))
    if(lane!=='d2')assert.deepEqual(edited.tracks[lane],first.tracks[lane])
  await capture('rendered')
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
  fs.writeFileSync(path.join(root,'passed.json'), JSON.stringify({counts,cycles:first.cycles,host:atom.getVersion()})+'\n')
}, 120000)
