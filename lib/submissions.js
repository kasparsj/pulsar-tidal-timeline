'use strict'

// Identify the same flat statements accepted by the offline compiler. This
// only determines replacement boundaries; the Python compiler validates all
// submitted expressions before the offline worker evaluates them.
const transportPattern=/^(?:resetCycles|setcps\s+\([0-9]+(?:\.[0-9]+)?(?:\s*\/\s*[0-9]+(?:\.[0-9]+)?){0,3}\)|setLength\s+"[0-9]+:[0-9]{2}"|setCyclesPerSection\s+[0-9]+)$/

function statements(source) {
  if(/[\t\v\f\x1c-\x1e\x85\u2028\u2029]|\r(?!\n)/.test(source))
    throw Error('Unsupported statement whitespace')
  const lines=source.split('\n'), entries=[]
  let current=null, inDo=false, doIndent=null, group=0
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
      if(inDo){group++;continue}
    } else {
      if(!inDo)throw Error('Unsupported statement indentation')
      if(doIndent===null)doIndent=indent
      if(indent!==doIndent)throw Error('Unsupported do indentation')
    }
    const lane=/^(d(?:[1-9]|1[0-6]))(?:\s|$)/.exec(body)
    if(inDo&&!lane&&!/^once(?:\s|$)/.test(body))throw Error('Unsupported do statement: '+body)
    current={start:row,end:row+1,indent,group:inDo?group:0,code:body}
    entries.push(current)
  }
  if(inDo && doIndent===null)throw Error('Empty do block')
  for(const entry of entries){
    const lane=/^(d(?:[1-9]|1[0-6]))\s+/.exec(entry.code)
    const binding=/^let\s+([a-z][a-zA-Z0-9_']*)(?=\s|=)/.exec(entry.code)
    entry.key=lane?.[1] || (binding?'let '+binding[1]:/^once\s+/.test(entry.code)?'once':null)
    entry.transport=transportPattern.test(entry.code)
  }
  const counts=new Map(), occurrences=new Map()
  for(const entry of entries)counts.set(entry.key,(counts.get(entry.key)||0)+1)
  for(const entry of entries){
    if(entry.key==='once'||(/^d\d+$/.test(entry.key)&&counts.get(entry.key)>1)){
      const index=(occurrences.get(entry.key)||0)+1
      occurrences.set(entry.key,index)
      entry.identity=entry.key+'@'+index
    }else entry.identity=entry.key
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

function structure(entries){
  return entries.filter(entry=>entry.key&&!entry.key.startsWith('let '))
    .map(entry=>entry.group+':'+entry.identity).join(',')
}

function changesFor(expression, editorSource, range) {
  const submitted=statements(dedent(expression))
  const changes=new Map()
  let original=null
  // An unrelated malformed pending edit must not block a normal, unique
  // submission. The merge still rejects multiple candidates in its baseline.
  if(editorSource!==undefined){
    try{original=statements(editorSource)}catch{/* No occurrence proof available. */}
  }
  for(const entry of submitted.entries){
    if(entry.transport)continue
    if(!entry.key)throw Error('Unsupported Eval submission')
    const candidates=original?.entries.filter(candidate=>candidate.key===entry.key)||[]
    let identity=entry.key
    if(entry.key==='once'||candidates.length>1){
      // A repeated lane or one-shot belongs to an authored cue occurrence.
      // Its submitted text and editor range must identify a single statement.
      const lastRow=range?.end?.row-(range?.end?.column===0?1:0)
      const matching=candidates.filter(candidate=>candidate.code===entry.code &&
        candidate.start>=range?.start?.row && candidate.end-1<=lastRow)
      if(matching.length!==1)throw Error('Ambiguous Eval occurrence: '+entry.key)
      identity=matching[0].identity
      changes.structure=structure(original.entries)
    }
    if(changes.has(identity))throw Error('Duplicate assignment in Eval: '+identity)
    const value=dedent(submitted.lines.slice(entry.start,entry.end).join('\n'))
    changes.set(identity,value)
  }
  return changes
}

function merge(source, updates) {
  const changes=new Map(updates)
  if(!changes.size)return source
  const prior=statements(source)
  if(updates.structure!==undefined && updates.structure!==structure(prior.entries))
    throw Error('Ambiguous Eval occurrence after structural changes')
  for(const key of changes.keys()){
    if(!key.includes('@')&&prior.entries.filter(entry=>entry.key===key).length>1)
      throw Error('Ambiguous Eval occurrence: '+key)
    if(key.includes('@')&&!prior.entries.some(entry=>entry.identity===key))
      throw Error('Missing Eval occurrence: '+key)
  }
  // Work backwards to keep source offsets stable.
  for(const entry of prior.entries.slice().reverse()){
    if(!changes.has(entry.identity))continue
    let value=changes.get(entry.identity)
    if(entry.indent>0 && /^(?:once|d(?:[1-9]|1[0-6]))(?:\s*--.*)?\s*$/.test(value.split('\n')[0]))
      value=statements(value).entries[0].code
    const replacement=value.split('\n').map(line=>' '.repeat(entry.indent)+line)
    prior.lines.splice(entry.start,entry.end-entry.start,...replacement)
    changes.delete(entry.identity)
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
  // Keep the identifying title and other leading comments above bindings.
  const first=composed.lines.findIndex(line=>line.trim()&&!line.trim().startsWith('--'))
  composed.lines.splice(first<0?composed.lines.length:first,0,...ordered)
  return composed.lines.join('\n')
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
// Leading score titles select the renderer's cue schedule and state replay.
function authoredTitles(source){
  const titles=[]
  for(const line of source.split(/\r?\n/)){
    const text=line.trim()
    if(text&&!text.startsWith('--'))break
    const title=text.match(/^-- (EMERGENCE|PULSE|MACHINE|DISSOLUTION) ·/)
    if(title)titles.push(title[1])
  }
  return titles.join(',')
}
function editedAfterSubmission(before,after,lanes){
  if(authoredTitles(before)!==authoredTitles(after))return lanes
  try{
    const previous=statements(before).entries, next=statements(after).entries
    if(previous.some(entry=>!entry.key&&!entry.transport)||next.some(entry=>!entry.key&&!entry.transport))
      return lanes
    const code=entries=>new Map(entries.filter(entry=>entry.key).map(entry=>[entry.identity,entry.code]))
    const a=code(previous), b=code(next)
    if(a.size!==previous.filter(entry=>entry.key).length||b.size!==next.filter(entry=>entry.key).length)
      return lanes
    const bindingOrder=entries=>entries.filter(entry=>entry.key?.startsWith('let ')).map(entry=>entry.key).join(',')
    if(bindingOrder(previous)!==bindingOrder(next))return lanes
    if(structure(previous)!==structure(next))return lanes
    const changed=[...new Set([...a.keys(),...b.keys()])].filter(key=>a.get(key)!==b.get(key))
      .map(key=>key.split('@')[0])
    return changed.some(key=>key.startsWith('let ')||!lanes.includes(key))?lanes:[...new Set(changed)]
  }catch{return lanes}
}

module.exports={merge,changesFor,editedAfterSubmission,EvalObserver}
