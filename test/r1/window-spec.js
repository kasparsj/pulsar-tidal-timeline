'use strict'
const assert = require('assert').strict
const fs = require('fs')
const path = require('path')
const {spec,delay,dispatch} = require('./panel')
const home = require('os').homedir()
const packages = home+'/.pulsar/packages/'
const timeline = 'tidal-timeline'
const clock = 'pulsar-tidal-clock'
const mode = process.env.R1_MODE
const keys = ['tidalcycles.ghciPath','tidalcycles.bootTidalPath']
const paths = ()=>keys.map(k=>atom.config.get(k))
const wait = async (check,label)=>{
  for(let i=0;i<500;i++) {
    if(check()) return
    await delay(25)
  }
  throw Error('Timeout '+label)
}

spec('Local archives '+mode,async workspace=>{
  fs.accessSync(home+'/.timeline-disposable')
  assert(fs.realpathSync(atom.getConfigDirPath()).startsWith(home+'/'))
  const editorPkg = atom.packages.loadPackage(packages+'tidalcycles')
  assert.equal(editorPkg.metadata.version,'4.3.0')
  for(const [key,value] of Object.entries({
    ...(mode==='previous'?{interpreter:'default'}:{}),
    ghciWorkingDirectory:home,'superDirt.autostart':false,
    'oscEval.enable':false,'eventHighlighting.enable':false
  })) atom.config.set('tidalcycles.'+key,value)
  const prior = [home+'/original-ghci',home+'/original.hs']
  const running = ['alone','first','last'].includes(mode)
  const selected = running ? JSON.parse(fs.readFileSync(home+'/selected.json')) : prior
  keys.forEach((key,i)=>atom.config.set(key,selected[i]))
  const activate = async name=>{
    const pkg = atom.packages.loadPackage(packages+name)
    assert.equal(pkg.path,packages+name)
    assert.equal(pkg.metadata.version,mode==='previous'?'0.1.0':'0.2.0-rc.1')
    const original = atom.getConfigDirPath
    // Jasmine creates a different config directory per process.
    atom.getConfigDirPath = ()=>home+'/.pulsar'
    try { await atom.packages.activatePackage(name) }
    finally { atom.getConfigDirPath = original }
    console.log('ACTIVE',name,pkg.metadata.version,process.pid)
    return pkg.mainModule
  }
  let main,provider
  const command = async name=>{
    assert(dispatch(name))
    assert(await main.operation,name+': '+main.lastError)
  }
  if(mode==='last') provider = await activate(clock)
  main = await activate(timeline)
  assert.equal(main.setup.root,home+'/.pulsar/tidal-timeline')
  assert.equal(atom.config.get(timeline+'.profile'),'Silent')
  if(!running) {
    if(mode==='previous') provider = await activate(clock)
    await command('setup')
    assert.deepEqual(paths(),prior)
    await command('select-boot')
    assert(paths().every(p=>p.startsWith(main.setup.root+'/') && fs.existsSync(p)))
    if(mode==='previous') {
      await command('restore-boot')
      await command('remove')
      assert.deepEqual(paths(),prior)
    } else fs.writeFileSync(home+'/selected.json',JSON.stringify(paths()),{flag:'wx'})
    console.log('PASS',mode,'Silent setup and selection',mode==='previous'?'restored and removed':'saved')
    return
  }
  assert(main.diagnostics().includes('object code'))
  assert(dispatch('show'))
  await atom.packages.activatePackage('status-bar')
  const ready = atom.packages.activatePackage(editorPkg.name)
  editorPkg.activateNow()
  await ready
  const editor = await atom.workspace.open(home+'/Score.tidal')
  const {repl} = editorPkg.mainModule
  await wait(()=>repl.editors.currentIsTidal(),'grammar')
  assert(atom.commands.dispatch(workspace,'tidalcycles:boot'))
  const ghci = repl.ghci
  try {
    await wait(()=>main.view.transport,'native transport')
    assert.equal(main.association.launch.pid,ghci.process.pid)
    assert(!main.view.linked)
    const lines = ['t1 "<bd!8 bd*2!4 [bd sd]!8>"','t2 "<cp!4 hh!4>"','t3 "<arpy!8 sn!8>"']
    editor.setText(lines.join('\n\n'))
    for(let i=0;i<3;i++) {
      editor.setCursorBufferPosition([2*i,0])
      assert(atom.commands.dispatch(atom.views.getView(editor),'tidalcycles:eval'))
      await wait(()=>main.view.rows.length===i+1,'row '+i)
    }
    console.log('PASS native PID',ghci.process.pid,'three rows')
    if(mode==='alone') {
      assert(!fs.existsSync(packages+clock))
      assert.equal(main.clockLink.providers.size,0)
    } else {
      if(!provider) provider = await activate(clock)
      assert(!provider.session)
      assert.equal(main.clockLink.providers.size,1)
      atom.config.set(clock+'.setLength','32')
      const local = main.serialize().length
      const send = cmd=>assert(atom.commands.dispatch(workspace,clock+':'+cmd))
      send('start-clock')
      await wait(()=>main.view.linked,'service link')
      assert.equal(provider.session,ghci)
      assert.equal(provider.provideClock().snapshot().publisher,main.session.feed.session)
      assert.equal(main.view.length,32)
      assert.equal(provider.snapshot.link,false)
      send('toggle-dashboard')
      assert(provider.panel.isVisible())
      const theme = mode==='first'?'dark':'light'
      const win = require(path.join(process.resourcesPath,'app.asar/node_modules/@electron/remote')).getCurrentWindow()
      Object.assign(workspace.style,{position:'fixed',inset:'0',display:'flex',visibility:'visible',zIndex:'99999',height:'100vh'})
      atom.config.set('core.themes',[`one-${theme}-ui`,`one-${theme}-syntax`])
      await atom.themes.activateThemes()
      await atom.packages.reloadActivePackageStyleSheets()
      for(const panel of atom.workspace.getBottomPanels()) if(panel!==main.panel) panel.hide()
      atom.workspace.getBottomDock().hide()
      win.setContentSize(1100,500)
      editor.scrollToBufferPosition([0,0])
      win.showInactive()
      await delay(900)
      assert(main.view.linked && main.view.rows.length===3)
      const image = await win.webContents.capturePage()
      assert(!image.isEmpty())
      fs.writeFileSync(process.env.R1_OUT+'/combined-'+theme+'.png',image.resize({width:1100}).toPNG(),{flag:'wx'})
      send('stop-clock')
      await wait(()=>!main.view.linked && main.view.transport && !provider.session,'native fallback')
      assert.equal(main.view.length,local)
      assert.equal(main.view.rows.length,3)
      console.log('PASS same interpreter, publisher, span, Stop, native fallback')
    }
  } finally {
    ghci.writeLine(':quit')
    await wait(()=>ghci.process.exitCode===0,'quit')
  }
  await command('restore-boot')
  assert.deepEqual(paths(),prior)
  await command('remove')
  assert(!fs.existsSync(main.setup.record))
  assert(selected.every(p=>!fs.existsSync(p)))
  console.log('PASS restored both paths and removed build')
})
