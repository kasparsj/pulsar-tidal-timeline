'use strict'
const assert = require('assert').strict
const fs = require('fs')
const os = require('os')
const {activate, delay, dispatch, spec} = require('./panel')

function key(element, key) {
  const event = new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true})
  element.dispatchEvent(event)
  assert(event.defaultPrevented, key)
}

spec('Preview navigation in a disposable profile', async workspace => {
  const home = os.homedir()
  fs.accessSync(home+'/.timeline-disposable')
  assert(fs.realpathSync(atom.getConfigDirPath()).startsWith(home+'/'))
  Object.assign(workspace.style, {position:'fixed', inset:'0', display:'flex', height:'100vh'})
  const main = await activate()
  const {view, resize} = main
  const tracks = Array.from({length:10}, (_, i) => ({
    id:i+1, start:64, cycles:[
      [['bd',0],['hh',0],['bd',.5]], i%2 ? [] : [['sd',-1]], i%3 ? [['cp',.25]] : null
    ]
  }))
  const draw = () => {
    const sampledAt = Date.now()
    view.receive({transport:{cycle:64.125, bpm:120, beatsPerCycle:4, sampledAt, session:'fixture'},
      tracks, tracksSampledAt:sampledAt, tracksSequence:1})
  }
  try {
    draw()
    const length = view.element.querySelector('.tt-length')
    length.click()
    const form = view.element.querySelector('.tt-edit')
    form.querySelector('input').value = '160'
    form.requestSubmit()
    const widths = view.manual.querySelector('input')
    widths.value = '16'
    view.manual.requestSubmit()
    await delay(120)
    assert.equal(view.span,160)
    assert.equal(view.body.childElementCount,10)
    assert.equal(view.body.querySelectorAll('.tt-hit').length,36)
    assert(view.axis.querySelector('.tt-section-marker'))
    assert(view.element.offsetWidth > 0 && view.body.clientHeight > 0)
    assert(view.element.scrollWidth <= view.element.clientWidth + 1)
    key(resize.handle,'Home')
    assert.equal(resize.bounds.height,42)
    key(resize.handle,'ArrowUp')
    assert.equal(resize.bounds.height,84)
    view.body.scrollTop = view.body.scrollHeight
    // Wait for Pulsar to deliver the scroll event after panel layout.
    for(let i=0;i<50&&!/10 of 10/.test(resize.range.textContent);i++)await delay(20)
    assert.match(resize.range.textContent,/10 of 10/)
    resize.fit.click()
    view.body.scrollTop = 0
    const zoom = view.nav.querySelector('[aria-label="Zoom in"]')
    for (let i=0; i<5; i++) zoom.click()
    assert.equal(view.span,5)
    assert(!view.follow)
    view.body.querySelector('.tt-sample').focus()
    key(document.activeElement,'ArrowDown')
    assert.match(view.detail.textContent,/d2 .*bd @ 0 .*hh @ 0/)
    key(document.activeElement,'ArrowRight')
    assert.equal(view.selection.cycle,65)
    key(resize.handle,'Home')
    view.rows[9].blocks.find(b=>b.kind==='sample').el.focus()
    const scrollTop = view.body.scrollTop
    assert(scrollTop > 0)
    const start = view.start
    const width = view.axis.clientWidth
    for (let i=0; i<3; i++) {
      view.body.dispatchEvent(new WheelEvent('wheel',{deltaX:25, cancelable:true}))
    }
    await new Promise(resolve => requestAnimationFrame(resolve))
    assert(Math.abs(view.start - start - 75 / width * view.span) < 1e-8)
    assert.deepEqual(view.selection,{id:10,cycle:64})
    assert.equal(document.activeElement.timeline.row.id,10)
    assert.equal(view.body.scrollTop,scrollTop)
    assert.match(view.detail.textContent,/d10 .*Cycle 64/)
    // Pan past the selected cycle in both directions.
    for (const direction of [1,-1.25]) {
      view.body.dispatchEvent(new WheelEvent('wheel',{deltaX:direction*width, cancelable:true}))
      await new Promise(resolve => requestAnimationFrame(resolve))
      assert.equal(document.activeElement.timeline.row.id,10)
      assert.equal(view.body.scrollTop,scrollTop)
      assert(view.selection.cycle >= view.start && view.selection.cycle < view.start+view.span)
      assert.equal(document.activeElement.timeline.block,
        direction===1 ? view.rows[9].blocks[0] : view.rows[9].blocks.at(-1))
    }
    resize.fit.click()
    view.followButton.click()
    assert(view.follow)
    view.fullButton.click()
    assert.equal(view.span,160)
    assert(dispatch('hide'))
    assert(dispatch('show'))
    const saved = main.serialize()
    assert.equal(saved.length,160)
    assert.equal(saved.localWidths,'16')
    assert.equal(saved.resize.mode,'fit')
    const publish = (cycle,cycles) => {
      const sampledAt = Date.now()
      view.receive({transport:{cycle,bpm:120,beatsPerCycle:4,sampledAt,session:'history'},
        tracks:[{id:1,start:cycle,cycles}],tracksSampledAt:sampledAt,tracksSequence:cycle})
    }
    publish(13,[[['bd',0]],[],[['hh',0]]])
    publish(14,[[],[['sd',0]]])
    publish(16,[[['cp',0]]])
    view.zoom=4
    view.pin=17
    view.follow=false
    view.paint()
    view.pan(-1)
    view.paint()
    const observed = view.body.querySelectorAll('.tt-observed')
    assert.equal(observed.length,2)
    assert.equal(getComputedStyle(observed[0]).borderBottomWidth,'3px')
    assert(observed[1].classList.contains('tt-rest'))
    assert(view.body.querySelector('.tt-unknown'))
    observed[0].focus()
    assert.match(view.detail.textContent,/Observed.*bd/)
    view.receive({transport:null, tracks:[]})
    assert.equal(view.body.childElementCount,0)
    assert.equal(view.detail.textContent,'')
  } finally {
    await atom.packages.deactivatePackage('tidal-timeline')
    assert(!resize.bar.isConnected)
  }
})
