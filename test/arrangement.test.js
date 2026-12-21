'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('fs')
const os=require('os')
const path=require('path')
const {decode,Reader}=require('../lib/arrangement-reader')

const token='p-42-'+'a'.repeat(32)
function fixture(stamp=Date.now(),loop=[7,5]) {
  const cycle=8.5
  return [token,stamp,cycle,[0,127,20],false,
    [[1,[[0,7,'Opening'],[7,12,'Center'],[12,19,'End']],[],[0.5],[1,1,false],'score'],
     [2,[[2,7,'Opening'],[7,12,'Center'],[12,17,'End']],[0],[0],[2,2,false],'score']],
    [['One',0,0],['Two',127,0],['Three',0,127]],'1:1',
    [[[0,7,0],[7,12,1],[12,19,2]],[[2,7,1],[7,12,2],[12,17,0]]],
    ['Asymmetric',19,true,['Low','High'],['X','Y','Blend']],1,loop]
}
function parse(frame,provider) {
  return decode(JSON.stringify(frame),token,frame[1],provider)
}
test('explicit loop maps absolute transport onto shared window, per-lane anchors differ',()=>{
  const f=fixture()
  assert.deepEqual(parse(f).position,{local:10.5,min:7,max:11})
  f[2]=10
  assert.equal(parse(f).position.local,7)
  f[2]=-1
  assert.equal(parse(f).position.local,11)
  f[2]=8.5
  f[11]=null
  assert.equal(parse(f).position.local,8.5)
  f[4]=true
  f[5][0][4][1]=0
  assert.equal(parse(f).frame[5][0][4][1],0)
  f[5][0][5]='off'
  f[5][0][3]=[]
  f[5][0][4]=[-1,-1,false]
  assert.match(parse(f).score.lanes[0].label,/Off/)
})
test('rejects invalid anchors, loop ranges, structure, mixed positions and malformed data',()=>{
  for (const change of [
    f=>f[5][0][4][0]=2, f=>f[5][0][4][1]=0,
    f=>f[11]=[0,7], f=>f[11]=[7,0], f=>f[9][2]=false,
    f=>f[8][0][1][0]=8, f=>f[8][0][1][2]=99,
    f=>f[5][0][5]='off', f=>f[5][0][3]=[1], f=>f[10]=2,
    f=>f[3].push(20),f=>f[5].reverse()
  ]) {
    const f=fixture(); change(f)
    assert.throws(()=>parse(f))
  }
})
test('finite score supports endpoint and no repeat',()=>{
  const f=fixture(undefined,null)
  f[9][2]=false
  f[2]=19
  for(const row of f[5]) { row[2]=[]; row[3]=[]; row[4]=[-1,-1,false] }
  assert.deepEqual(parse(f).position,{local:19,min:0,max:19})
})
test('provider enrichment is checked against live lane boundaries',()=>{
  const f=fixture()
  const provider={score:()=>parse(f).score}
  assert.equal(parse(f,provider).score.title,'Asymmetric')
  provider.score=()=>{
    const score=parse(f).score
    score.lanes[0].spans[0].start=1
    return score
  }
  assert.throws(()=>parse(f,provider))
})
test('reader withdraws invalid frames, fences commands across generation and suspension',t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'arrangement-test-')))
  t.after(()=>fs.rmSync(root,{recursive:true}))
  const {ino,dev}=fs.lstatSync(root)
  const selection={root,ino,dev,token}
  const put=(name,value)=>fs.writeFileSync(path.join(root,name),value,{mode:0o600})
  const slot=path.join(root,'arrangement-command')
  put('accepted','a'.repeat(32))
  put('selection',path.basename(root)+' '+token)
  let frame=fixture(Date.now()-10)
  const publish=()=>put('arrangement.json',JSON.stringify(frame))
  const next=()=>frame[1]++
  publish()
  const reader=new Reader(()=>selection,()=>null,()=>{})
  t.after(()=>reader.dispose())
  reader.resume()
  assert(reader.ready)
  assert(reader.send([7]))
  assert.equal(fs.readFileSync(slot,'utf8'),'("'+token+'","1:1",[7])')
  assert(!reader.send([8]))
  assert(reader.busy)
  fs.unlinkSync(slot)
  assert(!reader.send([12]))
  assert(!reader.busy)
  frame[7]='1:2'; next(); publish()
  assert(!reader.send([7]))
  assert(reader.send([8]))
  assert(!reader.busy)
  fs.unlinkSync(slot)
  frame[11]=null; next(); publish()
  reader.refresh()
  assert(!reader.ready)
  frame[7]='1:3'; next(); publish()
  reader.refresh()
  assert(reader.ready)
  reader.suspend()
  assert(!reader.send([7]))
  reader.dispose()
  assert(!reader.send([]))
})

test('hits are silent in gaps and after staggered ends, including stopped voices',()=>{
  const f=fixture(undefined,null)
  f[2]=18
  f[5][0][4]=[2,2,false]
  f[5][1][4]=[-1,-1,false]
  assert.throws(()=>parse(f))
  f[5][1][3]=[]
  assert.throws(()=>parse(f))
  f[5][1][2]=[]
  assert.doesNotThrow(()=>parse(f))
  f[2]=1
  f[5][0][4]=[0,0,false]
  f[5][1][5]='off'
  f[5][1][2]=[0.5]
  assert.throws(()=>parse(f))
  f[2]=3
  assert.doesNotThrow(()=>parse(f))
})

test('slow synchronous work cannot publish expired frames or commands',t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'arrangement-test-')))
  t.after(()=>fs.rmSync(root,{recursive:true}))
  const {ino,dev}=fs.lstatSync(root)
  const selection={root,ino,dev,token}
  const put=(name,value)=>fs.writeFileSync(path.join(root,name),value,{mode:0o600})
  const slot=path.join(root,'arrangement-command')
  const pause=()=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1100)
  put('accepted','a'.repeat(32))
  put('selection',path.basename(root)+' '+token)
  let frame=fixture()
  const publish=()=>put('arrangement.json',JSON.stringify(frame))
  let slow=true,slowDisplay=false
  const provider={score:frame=>{
    if(slow) pause()
    return parse(frame).score
  }}
  const reader=new Reader(()=>selection,()=>provider,frame=>{if(frame && slowDisplay) pause()})
  t.after(()=>reader.dispose())
  publish()
  reader.resume()
  assert(!reader.ready)
  slow=false
  frame=fixture()
  publish()
  reader.refresh()
  assert(reader.ready)
  slow=true
  reader.refresh()
  assert(!reader.ready)
  slow=false
  frame=fixture()
  publish()
  reader.refresh()
  assert(reader.ready)
  slowDisplay=true
  assert(!reader.send([8]))
  assert(!reader.ready)
  assert(!reader.busy)
  assert(!fs.existsSync(slot))
})
