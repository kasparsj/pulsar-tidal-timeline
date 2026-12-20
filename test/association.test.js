'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const Association=require('../lib/association')

function fixture() {
  let target, calls=0,resolve,reject,token='first'
  const ops={
    current:()=>target,
    attach:()=>{calls++;return new Promise((ok,fail)=>{resolve=ok;reject=fail})},
    selection:()=>{
      if(!token) throw Object.assign(Error('Missing selection'),{code:'ENOENT'})
      return token
    }
  }
  const service={
    feed:null,
    select(value){
      this.feed=value
      return {dispose:()=>{if(this.feed===value)this.clear()}}
    },
    clear(){this.feed=null}
  }
  const history=[]
  const create=()=>new Association(service,(...status)=>history.push(status),ops)
  return {create,service,history,calls:()=>calls,session(){target={child:{},ghci:{}};return target},
    finish(){resolve({root:'/tmp/one',pid:123})},fail(){reject(Error('Failed probe'))},token(value){token=value}}
}
const turn=()=>new Promise(resolve=>setImmediate(resolve))

test('disable leaves current publisher running, stop sticks, fresh enable detects once',async()=>{
  const f=fixture(),a=f.create()
  try {
    f.session()
    a.configure(false)
    assert.equal(f.calls(),0)
    a.configure(true)
    assert.equal(f.calls(),1)
    a.configure(false)
    f.finish()
    await turn()
    assert.equal(f.service.feed.session,'first')
    f.token(null)
    a.tick()
    await turn()
    assert.equal(f.service.feed,null)
    assert.equal(f.history.at(-1)[0],'Stopped')
    assert.equal(f.calls(),1)
    f.token('next')
    a.tick()
    await turn()
    assert.equal(f.service.feed.session,'next')
    f.session()
    a.tick()
    await turn()
    assert.equal(f.service.feed,null)
    assert.equal(f.calls(),1)
    a.configure(true)
    assert.equal(f.calls(),2)
    f.finish()
    await turn()
    assert.equal(f.service.feed.session,'next')
  } finally{a.dispose()}
})
test('reload while attach is pending or attached never creates another publisher',async()=>{
  const f=fixture()
  f.session()
  const a=f.create()
  a.configure(true)
  a.dispose()
  const b=f.create()
  try {
    b.configure(false)
    assert.equal(f.calls(),1)
    f.finish()
    await turn()
    b.tick()
    await turn()
    assert.equal(f.service.feed.session,'first')
    b.dispose()
    const c=f.create()
    try {
      c.configure(false)
      await turn()
      assert.equal(f.service.feed.session,'first')
      assert.equal(f.calls(),1)
      c.conflict()
      c.tick()
      await turn()
      assert.equal(f.service.feed,null)
      assert.equal(f.history.at(-1)[0],'Conflict')
    } finally {c.dispose()}
  } finally {b.dispose()}
})
test('failed attempts and ownership conflict persist until a new current GHCi',async()=>{
  const f=fixture(),a=f.create()
  try {
    f.session()
    a.configure(true)
    assert.throws(()=>a.explicit({}),/reserved/)
    f.fail()
    await turn()
    assert.deepEqual(f.history.at(-1),['Unverified','Failed probe'])
    a.configure(false)
    a.configure(true)
    assert.equal(f.calls(),1)
    f.session()
    a.tick()
    await turn()
    assert.equal(f.calls(),2)
    f.finish()
    await turn()
    assert.equal(f.service.feed.session,'first')
  } finally{a.dispose()}
})
