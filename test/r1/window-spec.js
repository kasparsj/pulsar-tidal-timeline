'use strict'
const assert=require('assert').strict
const fs=require('fs')
const {spec,delay,dispatch}=require('./panel')
const home=require('os').homedir()
const packages=home+'/.pulsar/packages/'
const mode=process.env.R1_MODE
const wait=async(check,label)=>{
  for(let i=0;i<500;i++) {
    if(check()) return
    await delay(25)
  }
  throw Error('Timeout '+label)
}
spec('Current local archives '+mode,async workspace=>{
  fs.accessSync(home+'/.timeline-disposable')
  assert(fs.realpathSync(atom.getConfigDirPath()).startsWith(home+'/'))
  const bootFile=home+'/BootTidal.hs'
  fs.writeFileSync(bootFile,[
    ':set -package tidal-core',
    ':set -XOverloadedStrings',
    'import Sound.Tidal.Context',
    'tidal <- startStream (defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False}) []',
    'let hush = streamHush tidal',
    ':set prompt "tidal> "'
  ].join('\n')+'\n')
  for(const [key,value] of Object.entries({
    interpreter:'default',ghciWorkingDirectory:home,'superDirt.autostart':false,
    'oscEval.enable':false,'eventHighlighting.enable':false,
    ghciPath:process.env.R1_GHCI,bootTidalPath:bootFile
  })) atom.config.set('tidalcycles.'+key,value)
  const paths=()=>['ghciPath','bootTidalPath'].map(key=>atom.config.get('tidalcycles.'+key))
  const prior=paths()
  const activate=async name=>{
    const pkg=atom.packages.loadPackage(packages+name)
    assert.equal(pkg.path,packages+name)
    assert.equal(pkg.metadata.version,name==='tidal-timeline' ? '0.2.0-rc.3' : '0.2.0-rc.2')
    await atom.packages.activatePackage(name)
    console.log('ACTIVE',name,pkg.metadata.version,process.pid)
    return pkg.mainModule
  }
  const clockCommand=command=>assert(atom.commands.dispatch(workspace,'pulsar-tidal-clock:'+command))
  let provider
  if (mode==='last') provider=await activate('pulsar-tidal-clock')
  const main=await activate('tidal-timeline')
  assert(dispatch('show'))
  const editorPkg=atom.packages.loadPackage(packages+'tidalcycles')
  assert.equal(editorPkg.metadata.version,'4.3.0')
  await atom.packages.activatePackage('status-bar')
  const ready=atom.packages.activatePackage(editorPkg.name)
  editorPkg.activateNow()
  await ready
  const editor=await atom.workspace.open(home+'/Score.tidal')
  const {repl}=editorPkg.mainModule
  await wait(()=>repl.editors.currentIsTidal(),'grammar')
  assert(atom.commands.dispatch(workspace,'tidalcycles:boot'))
  const ghci=repl.ghci
  let errors='',output=''
  ghci.on('stderr',s=>{errors+=s})
  ghci.on('stdout',s=>{output+=s})
  try {
    await wait(()=>output.includes('tidal>'),'boot')
    if(mode==='last') {
      clockCommand('start-clock')
      await wait(()=>provider.provideClock().snapshot(),'Clock online')
      assert.equal(provider.provideClock().snapshot().publisher,null)
    }
    assert(dispatch('enable-auto-start'))
    await wait(()=>main.view.transport,'native transport')
    assert.equal(main.association.launch.pid,ghci.process.pid)
    assert.deepEqual(paths(),prior)
    const lines=['t1 "<bd!8 bd*2!4 [bd sd]!8>"','t2 "<cp!4 hh!4>"','t3 "<arpy!8 sn!8>"']
    editor.setText(lines.join('\n\n'))
    for(let i=0;i<3;i++) {
      editor.setCursorBufferPosition([2*i,0])
      assert(atom.commands.dispatch(atom.views.getView(editor),'tidalcycles:eval'))
      await wait(()=>main.view.rows.length===i+1,'row '+i)
    }
    console.log('PASS three rows',ghci.process.pid)
    if(mode!=='alone') {
      if(!provider) provider=await activate('pulsar-tidal-clock')
      if(mode==='last'){
        assert.equal(provider.provideClock().snapshot().publisher,null)
        assert(!main.view.linked)
        clockCommand('stop-clock')
        await wait(()=>!provider.session,'Clock stopped')
      }
      atom.config.set('pulsar-tidal-clock.setLength','32')
      clockCommand('start-clock')
      await wait(()=>main.view.linked,'Clock linked')
      assert.equal(provider.provideClock().snapshot().publisher,main.session.feed.session)
      assert.equal(provider.session,ghci)
      assert.equal(provider.snapshot.link,false)
      assert.equal(main.view.length,32)
      clockCommand('stop-clock')
      await wait(()=>!main.view.linked && main.view.transport,'native fallback')
      console.log('PASS same interpreter, publisher, span, Stop, native fallback')
    }
    const token=main.session.feed.session
    assert(dispatch('disable-auto-start'))
    assert.equal(main.session.feed.session,token)
    assert.deepEqual(paths(),prior)
    assert.doesNotMatch(errors,/error:|Exception|Failed to Stream/)
  } finally{
    ghci.writeLine(':quit')
    await wait(()=>ghci.process.exitCode===0,'quit')
  }
  console.log('PASS current archive and untouched Tidal paths')
})
