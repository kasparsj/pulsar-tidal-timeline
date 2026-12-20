const assert = require('assert').strict
const fs = require('fs')
const path = require('path')
const {dispatch,delay,spec} = require('./panel')

spec('Timeline menu and saved Auto-Start settings',async()=>{
  const home=require('os').homedir()
  fs.accessSync(home+'/.timeline-disposable')
  assert(fs.realpathSync(atom.getConfigDirPath()).startsWith(home+'/'))
  const pkg=atom.packages.loadPackage(path.resolve(__dirname,'..'))
  const entries=()=>atom.menu.template.find(m=>m.label==='Packages')?.submenu
    .filter(m=>m.label==='Tidal Timeline').flatMap(m=>m.submenu.filter(x=>x.command)) || []
  const menu=action=>assert.deepEqual(entries().map(x=>x.label),
    ['Toggle Timeline','Enable for This Session',action+' Auto-Start','Diagnostics'])
  const keys=['tidalcycles.ghciPath','tidalcycles.bootTidalPath']
  const prior=[home+'/original-ghci',home+'/original.hs']
  keys.forEach((key,i)=>atom.config.set(key,prior[i]))
  const paths=()=>keys.map(key=>atom.config.get(key))
  const config='tidal-timeline.startOnBoot'
  try {
    await atom.packages.activatePackage(pkg.name)
    const main=pkg.mainModule
    menu('Enable')
    assert(dispatch('toggle') && main.panel.isVisible())
    assert(dispatch('toggle') && !main.panel.isVisible())
    assert(dispatch('enable-auto-start'))
    assert.equal(atom.config.get(config),true)
    menu('Disable')
    assert.deepEqual(paths(),prior)
    await atom.packages.deactivatePackage(pkg.name)
    assert.equal(entries().length,0)
    await atom.packages.activatePackage(pkg.name)
    menu('Disable')
    assert(main.association.enabled)
    assert(dispatch('disable-auto-start'))
    assert.equal(atom.config.get(config),false)
    menu('Enable')
    assert(!main.association.enabled)
    assert.deepEqual(paths(),prior)
    await atom.packages.activatePackage('settings-view')
    const item=await atom.workspace.open('atom://config/packages/tidal-timeline')
    const view=atom.views.getView(item)
    const field=()=>view.querySelector('[data-setting-key="tidal-timeline.startOnBoot"]')
    for(let i=0;i<200 && !field();i++) await delay(25)
    assert(field())
    assert.equal(view.querySelectorAll('.tidal-timeline-remove').length,0)
    atom.config.set(config,true)
    menu('Disable')
    assert(main.association.enabled)
    await atom.packages.deactivatePackage(pkg.name)
    assert.equal(entries().length,0)
    assert.deepEqual(paths(),prior)
    console.log('PASS four menu actions, saved Auto-Start through package reload, settings and untouched Tidal paths')
  } finally {
    await atom.packages.deactivatePackage(pkg.name)
  }
})
