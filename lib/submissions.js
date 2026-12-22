'use strict'

// Identify the same flat statements accepted by the offline compiler. This
// only determines replacement boundaries; the Python compiler validates all
// submitted expressions before the offline worker evaluates them.
const transportPattern=/^(?:resetCycles|setcps\s+\([0-9]+(?:\.[0-9]+)?(?:\s*\/\s*[0-9]+(?:\.[0-9]+)?){0,3}\)|setLength\s+"[0-9]+:[0-9]{2}"|setCyclesPerSection\s+[0-9]+)$/

function statements(source) {
  if(/[\t\v\f\x1c-\x1e\x85\u2028\u2029]|\r(?!\n)/.test(source))
    throw Error('Unsupported statement whitespace')
  const lines=source.split('\n'), entries=[]
  let current=null, inDo=false, doIndent=null
  for (let row=0; row<lines.length; row++) {
    const line=lines[row]
    let quoted=false, end=line.length
    for (let i=0;i<line.length;i++) {
      if(line[i]==='"') quoted=!quoted
      if(!quoted && line.slice(i,i+2)==='--'){end=i;break}
    }
    const body=line.slice(0,end).trim()
    if(!body)continue
    const indent=line.match(/^ */)[0].length
    if(current && indent>current.indent){
      current.end=row+1
      current.code+=' '+body
      continue
    }
    current=null
    if(indent===0){
      if(inDo && doIndent===null)throw Error('Empty do block')
      inDo=body==='do'
      doIndent=null
      if(inDo)continue
    } else {
      if(!inDo)throw Error('Unsupported statement indentation')
      if(doIndent===null)doIndent=indent
      if(indent!==doIndent)throw Error('Unsupported do indentation')
    }
    const lane=/^(d(?:[1-9]|1[0-6]))\s+/.exec(body)
    if(inDo&&!lane)throw Error('Unsupported do statement: '+body)
    current={start:row,end:row+1,indent,code:body}
    entries.push(current)
  }
  if(inDo && doIndent===null)throw Error('Empty do block')
  for(const entry of entries){
    const lane=/^(d(?:[1-9]|1[0-6]))\s+/.exec(entry.code)
    const binding=/^let\s+([a-z][a-zA-Z0-9_']*)(?=\s|=)/.exec(entry.code)
    entry.key=lane?.[1] || (binding?'let '+binding[1]:null)
    entry.transport=transportPattern.test(entry.code)
  }
  return {lines,entries}
}

function dedent(source) {
  const lines=source.split('\n')
  const nonempty=lines.filter(line=>line.trim())
  if(!nonempty.length)return ''
  const indent=nonempty.reduce((min,line)=>Math.min(min,line.match(/^ */)[0].length),Infinity)
  return lines.map(line=>line.slice(indent)).join('\n')
}

function changesFor(expression) {
  const submitted=statements(dedent(expression))
  const changes=new Map()
  for(const entry of submitted.entries){
    if(entry.transport)continue
    if(!entry.key)throw Error('Unsupported Eval submission')
    if(changes.has(entry.key))throw Error('Duplicate assignment in Eval: '+entry.key)
    const value=dedent(submitted.lines.slice(entry.start,entry.end).join('\n'))
    changes.set(entry.key,value)
  }
  return changes
}

function merge(source, updates) {
  const changes=new Map(updates)
  if(!changes.size)return source
  const prior=statements(source)
  // Work backwards to keep source offsets stable.
  for(const entry of prior.entries.slice().reverse()){
    if(!changes.has(entry.key))continue
    let value=changes.get(entry.key)
    if(entry.indent>0 && /^d(?:[1-9]|1[0-6])(?:\s*--.*)?\s*$/.test(value.split('\n')[0]))
      value=statements(value).entries[0].code
    const replacement=value.split('\n').map(line=>' '.repeat(entry.indent)+line)
    prior.lines.splice(entry.start,entry.end-entry.start,...replacement)
    changes.delete(entry.key)
  }
  const additions=[...changes]
  prior.lines.push(...additions.map(([,value])=>value))
  if(![...updates.keys()].some(key=>key.startsWith('let ')))return prior.lines.join('\n')

  // Shared definitions are interpreted in dependency order by the offline
  // compiler. Preserve their order unless a submitted dependency requires
  // moving a definition earlier. Quoted pattern text cannot be a dependency.
  const composed=statements(prior.lines.join('\n'))
  const definitions=composed.entries.filter(entry=>entry.key?.startsWith('let '))
  const names=new Set(definitions.map(entry=>entry.key.slice(4)))
  const unresolved=definitions.map(entry=>{
    const rhs=entry.code.slice(entry.code.indexOf('=')+1).replace(/"[^"]*"/g,'')
    const dependencies=new Set((rhs.match(/[a-zA-Z_][a-zA-Z0-9_']*/g)||[]).filter(name=>names.has(name)))
    return {entry,dependencies}
  })
  const ordered=[], ready=new Set()
  const append=entry=>{
    ordered.push(...composed.lines.slice(entry.start,entry.end))
    ready.add(entry.key.slice(4))
  }
  const alreadyOrdered=unresolved.every(item=>{
    if(![...item.dependencies].every(name=>ready.has(name)))return false
    ready.add(item.entry.key.slice(4))
    return true
  })
  ready.clear()
  if(alreadyOrdered){
    for(const {entry} of unresolved)append(entry)
    unresolved.length=0
  }
  while(unresolved.length){
    const index=unresolved.findIndex(item=>[...item.dependencies].every(name=>ready.has(name)))
    if(index<0)throw Error('Cyclic shared definitions')
    const [{entry}]=unresolved.splice(index,1)
    append(entry)
  }
  for(const entry of definitions.slice().reverse())
    composed.lines.splice(entry.start,entry.end-entry.start)
  return [...ordered,...composed.lines].join('\n')

}

// Scope the observation to the installed ordinary Eval method. Other writes
// (boot, hush, transport and custom writers) need no wrappers.
class EvalObserver {
  constructor(host, submit, sessionChanged, observationFailed){
    this.host=host
    this.submit=submit
    this.sessionChanged=sessionChanged
    this.observationFailed=observationFailed
  }
  connect(){
    const repl=this.host.packages?.getActivePackage('tidalcycles')?.mainModule?.repl
    if(repl===this.repl)return
    if(this.repl)this.sessionChanged()
    this.dispose()
    if(!repl || typeof repl.eval!=='function' || typeof repl.tidalSendExpression!=='function')return
    const original=repl.eval, observer=this
    this.repl=repl
    this.original=original
    this.wrapper=function(...args){
      let editor,source,observationError
      try{
        editor=observer.host.workspace.getActiveTextEditor()
        source=editor?.getText()
      }catch(error){observationError=error}
      const submissions=[]
      const before=repl.tidalSendExpression
      function capture(expression,range,...rest){
        const result=before.call(this,expression,range,...rest)
        try{
          if(range && typeof expression==='string')
            submissions.push({expression,range:{start:{...range.start},end:{...range.end}}})
        }catch(error){observationError=error}
        return result
      }
      repl.tidalSendExpression=capture
      try{return original.apply(this,args)}
      finally{
        if(repl.tidalSendExpression===capture)repl.tidalSendExpression=before
        try{
          if(observationError)observer.observationFailed(observationError)
          else if(submissions.length)observer.submit({editor,source,submissions,session:repl.ghci})
        }catch(error){
          try{observer.observationFailed(error)}
          catch(reportError){console.warn('Timeline could not display Eval observation error',reportError.message)}
        }
      }
    }
    repl.eval=this.wrapper
  }
  dispose(){
    if(this.repl && this.repl.eval===this.wrapper)this.repl.eval=this.original
    this.repl=null
  }
}
function editedAfterSubmission(before,after,lanes){
  try{
    const previous=statements(before).entries, next=statements(after).entries
    if(previous.some(entry=>!entry.key&&!entry.transport)||next.some(entry=>!entry.key&&!entry.transport))
      return lanes
    const code=entries=>new Map(entries.filter(entry=>entry.key).map(entry=>[entry.key,entry.code]))
    const a=code(previous), b=code(next)
    if(a.size!==previous.filter(entry=>entry.key).length||b.size!==next.filter(entry=>entry.key).length)
      return lanes
    const bindingOrder=entries=>entries.filter(entry=>entry.key?.startsWith('let ')).map(entry=>entry.key).join(',')
    if(bindingOrder(previous)!==bindingOrder(next))return lanes
    const changed=[...new Set([...a.keys(),...b.keys()])].filter(key=>a.get(key)!==b.get(key))
    return changed.some(key=>key.startsWith('let ')||!lanes.includes(key))?lanes:changed
  }catch{return lanes}
}

module.exports={merge,changesFor,editedAfterSubmission,EvalObserver}
