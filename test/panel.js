const assert = require('assert').strict
const path = require('path')
const delay = ms => new Promise(resolve => require('timers').setTimeout(resolve,ms))
const dispatch = name => atom.commands.dispatch(atom.views.getView(atom.workspace),'tidal-timeline:'+name)
async function activate() {
  const pkg = atom.packages.loadPackage(path.resolve(__dirname,'..'))
  await atom.packages.activatePackage(pkg.name)
  assert.ok(dispatch('show'))
  assert.ok(pkg.mainModule.panel.isVisible())
  return pkg.mainModule
}

function spec(title,run,timeout=45000) {
  describe(title,() => it('runs in Pulsar',() => {
    jasmine.useRealClock()
    let done = false, failure
    const workspace = atom.views.getView(atom.workspace)
    document.body.appendChild(workspace)
    run(workspace).catch(e => {failure=e}).finally(()=>{done=true})
    waitsFor(()=>done,title,timeout)
    runs(()=>{
      if (failure) throw failure
      expect(done).toBe(true)
    })
  }))
}
module.exports = {activate,dispatch,delay,spec}
