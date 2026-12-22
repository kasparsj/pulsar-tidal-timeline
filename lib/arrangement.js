'use strict'
const RULER=30
const COLORS=['#68c6bd','#8baee9','#e7b77d','#bda8eb','#9ac88c','#e492a0']
const KINDS=['onset','held','unknown']

function relativeTime([n,d],start) {
  return Number(BigInt(n)-BigInt(start)*BigInt(d))/d
}
function eventsFor(events,start) {
  return events.map(event=>{
    const [n,d]=event.part[0], whole=event.whole?.[0]
    const kind=!whole?'unknown':BigInt(n)*BigInt(whole[1])>BigInt(whole[0])*BigInt(d)?'held':'onset'
    return {event,from:relativeTime(event.part[0],start),to:relativeTime(event.part[1],start),kind}
  }).sort((a,b)=>a.from-b.from)
}
// Source has passed the renderer grammar. Follow its statement indentation
// to exclude mentions of lanes in a continuation or comment.
function sourceRow(source,lane,withTerminalStop=false) {
  if (/[\v\f\x1c-\x1e\x85\u2028\u2029]|\r(?!\n)/.test(source)) return null
  let indent=-1
  const rows=[]
  source.split(/\r?\n/).forEach((line,row)=>{
    let quoted=false
    for(let i=0;i<line.length;i++){
      if(line[i]==='"') quoted=!quoted
      if(!quoted&&line.slice(i,i+2)==='--'){line=line.slice(0,i);break}
    }
    const body=line.trim()
    if(!body) return
    const next=line.match(/^ */)[0].length
    if(indent>=0&&next>indent) return
    indent=body==='do'?-1:next
    if(body===lane||(body.startsWith(lane)&&/^\s/.test(body.slice(lane.length)))) rows.push(row)
  })
  // Only the validated single-score cue layout allows a second assignment.
  if(withTerminalStop && rows.length===2)return rows[0]
  return rows.length===1?rows[0]:null
}
function makeTracks(result){
  return Object.entries(result.tracks).sort(([a],[b])=>Number(a.slice(1))-Number(b.slice(1))).map(([lane,events],i)=>{
    const samples=[...new Set(events.map(e=>e.controls?.s?.[1]).filter(s=>typeof s==='string'))].sort()
    const fragments=eventsFor(events,result.start)
    return {lane,samples,events:fragments,onsets:fragments.filter(e=>e.kind==='onset').length,color:COLORS[i%COLORS.length]}
  })
}
function stackEvents(events,left,right,limit=Infinity){
  const slots=[],placed=[]
  for(const event of events){
    if(event.from>=right) break
    if(event.to<=left) continue
    let slot=slots.findIndex(end=>end<=event.from)
    if(slot<0) slot=slots.length
    if(slot>=limit) return {placed:[],count:slot+1}
    slots[slot]=event.to
    placed.push({...event,slot})
  }
  return {placed,count:slots.length}
}
// Even a zoomed viewport may contain very fine subdivisions. Fall back
// to counts when individual rectangles cannot be resolved at pixel scale.
function detailStack(events,left,right,limit,scale){
  if(scale<12)return null
  if(events.some(e=>e.from<right&&e.to>left&&(e.to-e.from)*scale<1))return null
  return stackEvents(events,left,right,limit)
}
function density(events,left,right,step){
  const first=Math.floor(left/step),last=Math.ceil(right/step)
  // Difference counts bound the work even when long events span the viewport.
  const changes=Array.from({length:last-first+1},()=>[0,0,0])
  for(const event of events){
    if(event.from>=right) break
    if(event.to<=left) continue
    const start=Math.max(first,Math.floor(event.from/step))
    const end=Math.min(last,Math.ceil(event.to/step))
    const k=KINDS.indexOf(event.kind)
    changes[start-first][k]++
    changes[end-first][k]--
  }
  const counts=[0,0,0]
  return changes.slice(0,-1).map((change,i)=>{
    change.forEach((v,k)=>counts[k]+=v)
    return {from:(first+i)*step,counts:[...counts]}
  })
}
function cueLabel(cue){
  const samples=[...new Set((cue.events||[]).map(event=>event.controls?.s?.[1]).filter(Boolean))]
  const action=cue.action==='once'?'Once':cue.action==='stop'?'Stop':'Replace'
  return [cue.cycle,action,cue.lane,...samples].filter(value=>value!==undefined).join(' · ')
}
function el(tag,cls,value){
  const node=document.createElement(tag)
  node.className=cls
  if(value) node.textContent=value
  return node
}
class Arrangement{
  constructor(host,getArrangement,getClock=()=>null){
    this.host=host
    this.getArrangement=getArrangement
    this.getClock=getClock
    this.element=el('section','ta-arrangement')
    this.element.setAttribute('aria-label','Offline arrangement')
    this.zoom=1
    this.height=400
    this.fitTracks=true
    this.tracks=[]
    this.hits=[]
    this.edited=new Set()
    const header=el('div','ta-header')
    const title=el('div','ta-title','Arrangement')
    title.append(el('span','ta-tag','RENDERED'),el('span','ta-live-status','Playback unverified'))
    this.summary=el('div','ta-summary','No arrangement loaded')
    this.summary.setAttribute('role','status')
    const controls=el('div','ta-controls')
    const button=(cls,label,action)=>{
      const b=el('button',cls,label)
      b.type='button'
      b.onclick=action
      controls.append(b)
      return b
    }
    this.reload=button('ta-reload','Reload composition',()=>
      host.commands.dispatch(host.views.getView(host.workspace),'tidal-timeline:preload-composition'))
    this.reload.hidden=true
    this.zoomOut=button('ta-zoom-out','−',()=>this.setZoom(this.zoom/2))
    this.zoomOut.setAttribute('aria-label','Zoom out')
    this.zoomIn=button('ta-zoom-in','+',()=>this.setZoom(this.zoom*2))
    this.zoomIn.setAttribute('aria-label','Zoom in')
    button('ta-fit-span','Fit span',()=>this.setZoom(1))
    button('ta-fit-tracks','Fit tracks',()=>{
      this.fitTracks=true
      this.scroll.scrollTop=0
      this.render()
    })
    button('ta-expand-tracks','Expand tracks',()=>{
      this.fitTracks=false
      this.render()
    })
    const size=el('label','ta-height','Height'),range=el('input','')
    range.type='range'
    range.min='150'
    range.max='650'
    range.value=String(this.height)
    range.oninput=()=>{this.height=Number(range.value);this.render()}
    size.append(range)
    controls.append(size)
    button('ta-close','×',()=>this.panel.hide()).setAttribute('aria-label','Hide arrangement')
    this.clockPosition=el('div','ta-clock-position','Clock unavailable')
    header.append(title,this.summary,this.clockPosition,controls)
    const legend=el('div','ta-legend')
    legend.append(el('span','ta-onset-key','Onset'),el('span','ta-held-key','Held'),
      el('span','ta-unknown-key','Unknown whole'),el('span','ta-rest-key','Rest'),
      el('span','ta-edit-key','Edited since render'))
    this.instruction=el('span','ta-instruction','Select a lane or event to locate its assignment')
    legend.append(this.instruction)
    this.cueList=el('div','ta-manual-cues')
    this.cueList.setAttribute('aria-label','Manual cues')
    this.cueList.hidden=true
    this.detail=el('div','ta-detail')
    this.detail.setAttribute('role','status')
    this.grid=el('div','ta-grid')
    this.labels=el('div','ta-labels')
    this.scroll=el('div','ta-scroll')
    this.spacer=el('div','ta-spacer')
    this.canvas=el('canvas','ta-canvas')
    this.canvas.setAttribute('aria-label','Arrangement event grid')
    this.playhead=el('div','ta-playhead')
    this.playhead.hidden=true
    this.playhead.setAttribute('aria-hidden','true')
    this.scroll.append(this.spacer,this.canvas,this.playhead)
    this.grid.append(this.labels,this.scroll)
    this.element.append(header,this.grid,legend,this.cueList,this.detail)
    this.scroll.onscroll=()=>this.paint()
    this.canvas.onclick=event=>{const hit=this.hit(event);if(hit)this.navigate(hit.lane)}
    this.canvas.onmousemove=event=>this.hover(event)
    this.canvas.onmouseleave=()=>{if(this.result)this.detail.textContent=this.error||''}
    this.panel=host.workspace.addBottomPanel({item:this.element,visible:false})
    this.visibility=this.panel.onDidChangeVisible(visible=>{if(visible)this.render()})
    this.resize=new ResizeObserver(()=>this.render())
    this.resize.observe(this.grid)
    this.timer=setInterval(()=>{if(this.panel.isVisible()&&this.result)this.getArrangement()},1000)
    this.clockTimer=setInterval(()=>{if(this.panel.isVisible())this.updateClock()},150)
  }
  update(state){
    const result=state.status==='loaded'||state.status==='edited'?state.result:null
    this.composition=!!state.composition
    this.reload.hidden=!this.composition||state.status==='loading'
    this.edited=new Set(state.edited||[])
    if(result!==this.result){
      const preserve=this.result&&result&&state.restored
      this.result=result
      this.hits=[]
      this.tracks=result?makeTracks(result):[]
      if(!preserve){this.zoom=1;this.scroll.scrollLeft=this.scroll.scrollTop=0}
      this.makeLabels()
      this.makeCues()
    }
    this.updateLabels(state.status==='loaded'&&(state.refreshing||state.error||this.composition)?'edited':state.status)
    this.element.dataset.status=state.status
    this.summary.textContent=result?
      `${result.start}–${result.start+result.cycles} cycles · ${this.tracks.length} lanes · ${this.tracks.reduce((n,t)=>n+t.events.length,0)} fragments · ${this.tracks.reduce((n,t)=>n+t.onsets,0)} onsets${state.reused?' · Reused':''}${this.edited.size?' · '+this.edited.size+' edited':''}${state.refreshing?' · Rendering submission…':''}${state.error?' · Refresh failed':''}`:
      ({idle:'No arrangement loaded',loading:'Rendering arrangement…',stale:'Arrangement changed',cancelled:'Preload cancelled',error:'Preload failed'}[state.status]||state.status)
    this.error=state.error
    this.summary.title=state.error||''
    this.detail.textContent=state.error||''
    this.instruction.textContent=!result?'':(state.status==='edited'||state.refreshing||state.error)?'Previous render retained · navigation disabled until rendered again':
      this.composition?(state.submitted?'Eval submitted · manual plan unchanged · playback unverified':'Manual plan · cues require Eval'):'Select a lane or event to locate its assignment'
    if(state.status==='loading'||state.status==='error'||(state.status==='loaded'&&!state.restored)) this.panel.show()
    if(!result)this.updateClock()
    this.render()
  }
  makeCues(){
    const cues=this.result?.cues||[]
    this.cueList.hidden=!cues.length
    this.cueList.replaceChildren()
    this.cueFocus=null
    this.cueList.scrollLeft=0
    if(!cues.length)return
    this.cueList.append(el('strong','','Manual cues'))
    const stops=cues.filter(cue=>cue.cycle===480&&cue.action==='stop')
    const grouped=stops.map(cue=>cue.lane).join(',')==='d3,d4,d5,d6,d7,d9,d10,d1,d2'
    for(const cue of cues){
      const index=grouped?stops.indexOf(cue):-1
      if(index!==-1&&index!==0&&index!==7)continue
      const label=el('span','ta-cue',cueLabel(cue))
      if(index!==-1){
        label.textContent=index===0?'480 · Stop 1 · d3–7, d9, d10':'480 · Stop 2 · d1, d2'
      }
      label.dataset.cycle=String(cue.cycle)
      label.dataset.action=cue.action
      if(index===-1&&cue.lane)label.dataset.lane=cue.lane
      label.title=(cue.events||[]).map(event=>Object.entries(event.controls||{})
        .map(([key,value])=>key+' '+value[1]).join(' · ')).join('\n')||label.textContent
      this.cueList.append(label)
    }
  }
  makeLabels(){
    this.labels.replaceChildren(el('div','ta-lane-heading','TRACK · ONSETS / FRAGS'))
    const displayed=this.result
    for(const [index,track] of this.tracks.entries()){
      const label=el('button','ta-lane')
      label.type='button'
      label.dataset.lane=track.lane
      label.style.setProperty('--tone',track.color)
      const sample=track.samples.join(', ')||(track.events.length?'Unknown sample':'Rest')
      label.append(el('b','',track.lane),el('span','ta-samples',sample),el('small','',track.events.length?String(track.events.length):'—'))
      label.dataset.sample=sample
      label.onclick=()=>{if(this.result===displayed)this.navigate(track.lane)}
      label.onfocus=()=>{if(this.result===displayed)this.revealLane(index)}
      this.labels.append(label)
    }
  }
  updateLabels(status){
    for(let i=0;i<this.tracks.length;i++){
      const track=this.tracks[i],label=this.labels.children[i+1]
      const edited=this.edited.has(track.lane)
      label.dataset.sourceState=edited?'edited':'rendered'
      label.lastElementChild.textContent=edited?'Edited':track.events.length?track.onsets+' / '+track.events.length:'—'
      label.title=`${track.lane} · ${label.dataset.sample} · ${track.onsets} onsets / ${track.events.length} fragments · ${edited?'Edited since render · ':''}Playback unverified${status==='loaded'?' · Go to assignment':''}`
      label.setAttribute('aria-disabled',String(status!=='loaded'))
    }
  }
  revealLane(index){
    const top=index*this.rowHeight,bottom=top+this.rowHeight
    const available=this.scroll.clientHeight-RULER
    if(top<this.scroll.scrollTop)this.scroll.scrollTop=top
    else if(bottom>this.scroll.scrollTop+available)this.scroll.scrollTop=bottom-available
    this.paint()
  }
  setZoom(value){
    if(!this.result)return
    const fraction=(this.scroll.scrollLeft+this.scroll.clientWidth/2)/this.contentWidth
    this.zoom=Math.max(1,Math.min(256,value))
    this.render()
    this.scroll.scrollLeft=this.zoom===1?0:fraction*this.contentWidth-this.scroll.clientWidth/2
    this.paint()
  }
  render(){
    if(!this.panel?.isVisible())return
    this.grid.style.height=this.result?`min(${this.height}px, 56vh)`:'64px'
    const width=this.scroll.clientWidth,height=this.scroll.clientHeight
    if(!width||!height)return
    this.rowHeight=this.fitTracks?Math.max(16,Math.floor((height-RULER)/Math.max(1,this.tracks.length))):42
    this.contentWidth=Math.max(width,width*this.zoom)
    this.spacer.style.width=`${this.contentWidth}px`
    this.spacer.style.height=`${Math.max(height,RULER+this.tracks.length*this.rowHeight)}px`
    this.zoomIn.disabled=!this.result||this.zoom>=256
    this.zoomOut.disabled=!this.result||this.zoom===1
    this.paint()
  }
  paint(){
    const width=this.scroll.clientWidth,height=this.scroll.clientHeight
    if(!width||!height||!this.rowHeight)return
    const ratio=window.devicePixelRatio||1
    this.canvas.style.width=`${width}px`
    this.canvas.style.height=`${height}px`
    if(this.canvas.width!==Math.round(width*ratio)||this.canvas.height!==Math.round(height*ratio)){
      this.canvas.width=Math.round(width*ratio)
      this.canvas.height=Math.round(height*ratio)
    }
    const ctx=this.canvas.getContext('2d')
    ctx.setTransform(ratio,0,0,ratio,0,0)
    ctx.fillStyle='#131a24'
    ctx.fillRect(0,0,width,height)
    this.hits=[]
    const offsetY=this.scroll.scrollTop,offsetX=this.scroll.scrollLeft
    for(let i=0;i<this.tracks.length;i++){
      const label=this.labels.children[i+1]
      label.style.height=`${this.rowHeight}px`
      label.style.top=`${RULER+i*this.rowHeight-offsetY}px`
    }
    if(!this.result){this.updateClock();return}
    const scale=this.contentWidth/this.result.cycles
    const left=offsetX/scale,right=(offsetX+width)/scale
    const x=t=>t*scale-offsetX
    for(let i=0;i<this.tracks.length;i++){
      const track=this.tracks[i],y=RULER+i*this.rowHeight-offsetY
      if(y+this.rowHeight<=RULER||y>=height)continue
      ctx.fillStyle=i%2?'#18212d':'#1c2633'
      ctx.fillRect(0,y,width,this.rowHeight-1)
      if(!track.events.length){
        ctx.fillStyle='#8796a8'
        ctx.font='10px system-ui'
        ctx.fillText('REST',8,y+Math.min(16,this.rowHeight-3))
        continue
      }
      const limit=Math.max(1,Math.floor((this.rowHeight-4)/2))
      const stacked=detailStack(track.events,left,right,limit,scale)
      if(stacked&&stacked.count<=limit){
        const slotHeight=Math.min(15,(this.rowHeight-4)/Math.max(1,stacked.count))
        for(const e of stacked.placed){
          this.drawHit(ctx,{lane:track.lane,x:x(e.from),y:y+2+e.slot*slotHeight,
            w:Math.max(1,x(e.to)-x(e.from)),h:Math.max(1,slotHeight-1),event:e.event,kind:e.kind},track.color)
        }
      }else{
        const step=Math.max(1/16,2**Math.ceil(Math.log2(3/scale)))
        for(const {from,counts} of density(track.events,left,right,step)){
          const total=counts.reduce((a,b)=>a+b,0)
          if(!total)continue
          const bar=Math.min(this.rowHeight-3,5+Math.log2(total)*6)
          let bottom=y+this.rowHeight-2
          counts.forEach((count,k)=>{
            if(!count)return
            const h=Math.max(1,bar*count/total)
            bottom-=h
            this.drawHit(ctx,{lane:track.lane,x:x(from),y:bottom,w:Math.max(1,step*scale-.8),h,count,kind:KINDS[k]},track.color)
          })
        }
      }
    }
    ctx.fillStyle='#27374a'
    ctx.fillRect(0,0,width,RULER)
    ctx.font='11px system-ui'
    const start=this.result.start,interval=scale>=44?1:scale>=12?4:16
    const labelStep=Math.max(interval,2**Math.ceil(Math.log2((String(start+this.result.cycles).length*7+14)/scale)))
    for(let cycle=Math.ceil((start+left)/interval)*interval;cycle<=start+right;cycle+=interval){
      const px=x(cycle-start),section=cycle%16===0
      ctx.fillStyle=section?'#586b83':'#324256'
      ctx.fillRect(Math.floor(px),section?0:RULER-6,1,section?height:6)
      ctx.fillStyle=section?'#eef4ff':'#9daec2'
      if(cycle%labelStep===0&&px+ctx.measureText(String(cycle)).width+4<width)ctx.fillText(String(cycle),px+4,20)
    }
    ctx.fillStyle='#eef4ff'
    if(offsetX===0&&start%interval!==0)ctx.fillText(String(start),4,20)
    if(right>=this.result.cycles-.001){
      const end=String(start+this.result.cycles)
      ctx.fillText(end,width-ctx.measureText(end).width-4,9)
    }
    const cueCycles=new Set((this.result.cues||[]).map(cue=>cue.cycle))
    ctx.fillStyle='#ffcb73'
    for(const cycle of cueCycles){
      if(cycle<start+left||cycle>start+right)continue
      const px=Math.max(0,Math.min(width-2,Math.floor(x(cycle-start))))
      ctx.fillRect(px,0,2,RULER)
      for(let y=RULER;y<height;y+=8)ctx.fillRect(px,y,1,4)
    }
    this.updateClock()
  }
  updateClock(){
    const result=this.result
    let sample=null
    try { if(result)sample=this.getClock(result) } catch { /* Clock may disconnect. */ }
    const within=sample&&Number.isFinite(sample.cycle)&&sample.cycle>=result.start&&sample.cycle<result.start+result.cycles
    this.playhead.hidden=!within||!this.contentWidth
    const caption=within?
      `Clock · cycle ${sample.cycle.toFixed(2)}${sample.pass==null?'':' · pass '+sample.pass}`:'Clock · position unavailable'
    if(this.clockPosition.textContent!==caption)this.clockPosition.textContent=caption
    if(result?.cues?.length&&this.contentWidth&&this.panel.isVisible()){
      const scale=this.contentWidth/result.cycles
      const left=result.start+this.scroll.scrollLeft/scale
      const right=left+this.scroll.clientWidth/scale
      const cycle=sample?.cueCycle??sample?.cycle
      let focus=(left+right)/2
      if(cycle>=left&&cycle<=right)focus=cycle
      else if(this.zoom===1)focus=cycle>=right?right:left
      this.focusCues(focus)
    }
    if(within&&this.contentWidth){
      const px=(sample.cycle-result.start)*this.contentWidth/result.cycles
      this.playhead.style.left=`${Math.min(this.contentWidth-2,px)}px`
      this.playhead.style.top=`${this.scroll.scrollTop}px`
      this.playhead.style.height=`${this.scroll.clientHeight}px`
    }
  }
  focusCues(focus){
    const cues=this.result.cues
    // Keep the entire nearest group together. Only reposition on a group
    // change so the performer can inspect adjacent cues between clock ticks.
    const target=cues.reduce((a,b)=>Math.abs(b.cycle-focus)<Math.abs(a.cycle-focus)?b:a).cycle
    if(this.cueFocus===target)return
    this.cueFocus=target
    const labels=[...this.cueList.querySelectorAll('.ta-cue')]
    for(const label of labels)label.classList.toggle('ta-current',Number(label.dataset.cycle)===target)
    const first=labels.find(label=>Number(label.dataset.cycle)===target)
    this.cueList.scrollLeft+=first.getBoundingClientRect().left-this.cueList.getBoundingClientRect().left-8
  }
  drawHit(ctx,rect,tone){
    ctx.fillStyle=rect.kind==='unknown'?'#dba1f0':tone
    ctx.globalAlpha=rect.kind==='held'?.43:.92
    ctx.fillRect(rect.x,rect.y,rect.w,rect.h)
    ctx.globalAlpha=1
    if(rect.event&&rect.kind==='onset'&&rect.w>=3){
      ctx.fillStyle='#19212c'
      ctx.fillRect(rect.x,rect.y,1,rect.h)
    }
    this.hits.push(rect)
  }
  hit(event){
    const {left,top}=this.canvas.getBoundingClientRect()
    const x=event.clientX-left,y=event.clientY-top
    if(y<RULER)return null
    for(let i=this.hits.length-1;i>=0;i--){
      const rect=this.hits[i]
      if(x>=rect.x&&x<rect.x+rect.w&&y>=rect.y&&y<rect.y+rect.h)return rect
    }
    return null
  }
  hover(event){
    if(!this.result||this.error)return
    const rect=this.hit(event)
    this.canvas.style.cursor=rect&&!this.edited.size?'pointer':'default'
    const pan=rect?.event?.controls?.pan?.[1]
    this.detail.textContent=rect?
      `${rect.lane} · Rendered · ${this.edited.has(rect.lane)?'Edited since render · ':''}${rect.kind}${rect.count?` · ${rect.count} fragments in this interval`:
        ` · ${rect.event.controls?.s?.[1]||'Unknown sample'}${pan!=null?' · Pan '+pan:''} · Part ${rect.event.part.map(([n,d])=>d===1?n:n+'/'+d).join(' → ')}`}`:''
  }
  navigate(lane){
    const displayed=this.result,state=this.getArrangement()
    if(this.composition||!displayed||state.status!=='loaded'||state.refreshing||state.error||state.result!==displayed)return
    const editor=this.host.workspace.getActiveTextEditor()
    if(!editor)return
    const row=sourceRow(editor.getText(),lane,Array.isArray(displayed.cues))
    if(row===null){this.detail.textContent='Could not verify a unique lane assignment';return}
    editor.setCursorBufferPosition([row,0])
    editor.scrollToBufferPosition([row,0],{center:true})
    this.host.views.getView(editor).focus()
    this.detail.textContent=`${lane} · assignment at line ${row+1}`
  }
  dispose(){
    clearInterval(this.timer)
    clearInterval(this.clockTimer)
    this.resize.disconnect()
    this.visibility.dispose()
    this.panel.destroy()
    this.element.remove()
    this.hits=[]
    this.tracks=[]
    this.result=null
  }
}
module.exports=Arrangement
Object.assign(module.exports,{eventsFor,sourceRow,density,stackEvents,detailStack,makeTracks,cueLabel})
