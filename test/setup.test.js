const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {spawnSync} = require('node:child_process')
const {Setup,verify,versions} = require('../lib/setup')

test('version gate rejects wrong or ambiguous loaded libraries',()=>{
  const log = 'GHCi, version 9.6.7:\n-package-id tdl-1.10.1-77a62669\n-package-id tdl-cr-1.10.1-51f917de'
  for (const bad of [log.replace('9.6.7','9.6.6'),log.replace('1.10.1','1.9.5'),
    log.replace('cr-1','cr-2'),log.replace('77a62669','alternate'),log+'\n-package-id tdl-1.9.5-c']) assert.throws(()=>versions(bad))
})

test('private setup, normal and damaged boot, explicit selection and safe removal',async()=>{
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'setup test-')))
  const cfg = new Map([['tidalcycles.interpreter','default'],['tidalcycles.bootTidalPath','prior']])
  let child
  global.atom = {getConfigDirPath:()=>home,config:{
    get:k=>cfg.get(k),set:(k,v)=>cfg.set(k,v),unset:k=>cfg.delete(k)
  },packages:{getActivePackage:()=>({mainModule:{repl:{ghci:{process:child}}}}),
    getLoadedPackage:()=>({metadata:{version:'4.3.0'}})}}
  const setup = new Setup()
  try {
    const dir = await setup.prepare()
    console.log('verified',verify(dir).ids)
    assert.equal(await setup.prepare(),dir)
    assert.equal(cfg.get('tidalcycles.bootTidalPath'),'prior')
    for (const interpreter of ['stack','nix','listener','unknown']) {
      cfg.set('tidalcycles.interpreter',interpreter)
      assert.throws(()=>setup.select(),/default tidalcycles interpreter/)
      assert.equal(cfg.get('tidalcycles.bootTidalPath'),'prior')
      assert.ok(!fs.existsSync(setup.record))
    }
    cfg.delete('tidalcycles.interpreter')
    setup.select()
    assert.equal(cfg.has('tidalcycles.interpreter'),false)
    cfg.set('tidalcycles.interpreter','default')
    setup.select()
    const exe = cfg.get('tidalcycles.ghciPath')
    const boot = fs.readFileSync(cfg.get('tidalcycles.bootTidalPath'),'utf8')
    child = {exitCode:null,signalCode:null}
    await assert.rejects(setup.prepare(),/Close/)
    assert.throws(()=>setup.remove(),/Close/)
    child = null
    const run = body => {
      const r = spawnSync(exe,[],{input:boot+'\n'+body+'\n:quit\n',cwd:home,timeout:15000,encoding:'utf8',
        env:{...process.env,GHC_ENVIRONMENT:path.join(home,'absent')}})
      assert.equal(r.status,0,r.stderr)
      return r.stdout+r.stderr
    }
    const normal = run('t12 "<hh!4>"\nd16 $ s "bd"\nTL.sample timeline >>= print\nTLLaunch.stop timelinePublisher\nTLLaunch.stop timelinePublisher\nsecond <- TLLaunch.boot timeline\nTLLaunch.stop timelinePublisher\nTLLaunch.stop second')
    assert.doesNotMatch(normal,/error:|Exception|Compiling/)
    assert.match(normal,/tidal> \[\]/)
    fs.unlinkSync(path.join(dir,'Timeline.o'))
    const fallback = run('d1 $ s "bd"\nstreamList tidal\nhush')
    assert.match(fallback,/Timeline unavailable/)
    assert.match(fallback,/tidal> 1\n/)
    assert.doesNotMatch(fallback,/error:|Exception/)
    assert.ok(!fs.existsSync(path.join(dir,'Timeline.o')))
    fs.writeFileSync(path.join(dir,'BootTidal.hs'),'my changes')
    fs.writeFileSync(path.join(dir,'mine'),'untouched')
    assert.notEqual(await setup.prepare(),dir)
    const launch = path.join(dir,'launch-other')
    fs.mkdirSync(launch,{mode:0o700})
    fs.writeFileSync(path.join(launch,'owner'),String(process.pid))
    assert.throws(()=>setup.remove(),/Close all/)
    fs.rmSync(launch,{recursive:true})
    const saved = fs.readFileSync(setup.record)
    fs.unlinkSync(setup.record)
    assert.throws(()=>setup.remove(),/Restore/)
    fs.writeFileSync(setup.record,saved)
    const set = atom.config.set
    atom.config.set = ()=>false
    assert.throws(()=>setup.remove(),/restore/)
    assert.ok(fs.existsSync(setup.record) && fs.existsSync(exe))
    atom.config.set = set
    setup.remove()
    setup.remove()
    assert.equal(cfg.get('tidalcycles.bootTidalPath'),'prior')
    assert.equal(cfg.has('tidalcycles.ghciPath'),false)
    assert.equal(fs.readFileSync(path.join(dir,'BootTidal.hs'),'utf8'),'my changes')
    assert.equal(fs.readFileSync(path.join(dir,'mine'),'utf8'),'untouched')
    assert.ok(!fs.existsSync(exe))
  } finally {
    delete global.atom
    fs.rmSync(home,{recursive:true,force:true})
  }
})
