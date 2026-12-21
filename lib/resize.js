'use strict'

const editorReserve = 120
const defaultHeight = 168

function sizes(workspace, chrome, row, total, state) {
  const available = Math.max(0, Math.floor(workspace - editorReserve - chrome))
  const minimum = Math.min(row, total)
  const maximum = Math.max(minimum,Math.min(total, available))
  const target = state.mode === 'fit' ? total : state.height
  return {minimum, maximum, height:Math.round(Math.max(minimum,Math.min(maximum,target)))}
}

// Pulsar lays its header/footer and top/bottom panels outside the editor panes.
// Remove sibling heights from the measured workspace, adding Timeline's own
// rendered height back so a resize does not change the budget.
function panelBudget(workspace, root, containers) {
  const occupied = containers.reduce((sum,container)=>{
    const height = container.getBoundingClientRect().height
    const ownHeight = container.contains(root) ? root.getBoundingClientRect().height : 0
    return sum+Math.max(0,height-ownHeight)
  },0)
  return Math.max(0,workspace.clientHeight-occupied)
}

function resizeState(saved) {
  return {
    mode:saved?.mode === 'manual' ? 'manual' : 'fit',
    height:Number.isFinite(saved?.height) && saved.height > 0 ? saved.height : defaultHeight
  }
}

class PanelResize {
  constructor(view, saved, workspace) {
    this.root = view.element
    this.body = view.body
    this.workspace = workspace
    this.state = resizeState(saved)
    const bar = document.createElement('div')
    bar.className = 'tt-resize-bar'
    const handle = this.handle = document.createElement('div')
    handle.className = 'tt-resize-handle'
    handle.tabIndex = 0
    handle.setAttribute('role','separator')
    handle.setAttribute('aria-orientation','horizontal')
    handle.setAttribute('aria-label','Timeline track panel height')
    handle.title = 'Drag up to show more tracks. Arrow keys resize.'
    const controls = document.createElement('div')
    controls.className = 'tt-size-controls'
    const fit = this.fit = document.createElement('button')
    fit.className = 'btn'
    fit.type = 'button'
    fit.textContent = 'Fit tracks'
    this.range = document.createElement('span')
    this.range.className = 'tt-visible-range'
    controls.append(fit,this.range)
    bar.append(handle,controls)
    this.root.prepend(bar)
    this.bar = bar
    this.fit.onclick = () => {
      this.cancel()
      this.state.mode = 'fit'
      this.update()
    }
    handle.onpointerdown = event => {
      if (event.button !== 0 || !this.bounds || this.drag) return
      event.preventDefault()
      handle.focus()
      handle.setPointerCapture(event.pointerId)
      this.drag = {id:event.pointerId, y:event.clientY, height:this.bounds.height, original:{...this.state}}
    }
    handle.onpointermove = event => {
      if (this.drag?.id !== event.pointerId) return
      this.manual(this.drag.height + this.drag.y - event.clientY)
    }
    handle.onpointerup = event => {
      if (this.drag?.id !== event.pointerId) return
      this.endDrag()
    }
    handle.onpointercancel = event => {
      if (this.drag?.id === event.pointerId) this.cancel()
    }
    handle.onlostpointercapture = event => {
      if (this.drag?.id === event.pointerId) this.cancel()
    }
    handle.onkeydown = event => {
      if (!this.bounds) return
      if (event.key === 'Escape' && this.drag) {
        this.cancel()
      } else {
        const {height, minimum, maximum} = this.bounds
        const next = {
          ArrowUp:height+this.rowHeight, ArrowDown:height-this.rowHeight,
          Home:minimum, End:maximum
        }[event.key]
        if (next === undefined) return
        this.manual(next)
      }
      event.preventDefault()
      event.stopPropagation()
    }
    this.onScroll = () => this.updateRange()
    this.body.addEventListener('scroll',this.onScroll)
    this.resizeObserver = new ResizeObserver(() => this.update())
    this.resizeObserver.observe(workspace)
    this.containers = ['header','top','bottom','footer']
      .map(side=>workspace.querySelector('atom-panel-container.'+side))
      .filter(Boolean)
    for (const container of this.containers) this.resizeObserver.observe(container)
    this.resizeObserver.observe(this.root)
    this.resizeObserver.observe(this.body)
    for (const child of this.root.children) this.resizeObserver.observe(child)
    this.mutationObserver = new MutationObserver(() => this.update())
    this.mutationObserver.observe(this.body,{childList:true})
    this.update()
  }

  serialize() { return {...this.state} }

  manual(height) {
    if (!this.bounds) return
    this.state = {mode:'manual',height:Math.max(this.bounds.minimum,Math.min(this.bounds.maximum,height)) || this.state.height}
    this.update()
  }

  endDrag() {
    const drag = this.drag
    this.drag = null
    if (drag && this.handle.hasPointerCapture(drag.id)) this.handle.releasePointerCapture(drag.id)
  }

  cancel() {
    if (!this.drag) return
    this.state = this.drag.original
    this.endDrag()
    this.update()
  }

  show(visible) {
    if (!visible) this.cancel()
    else this.update()
  }

  update() {
    if (!this.root.isConnected || !this.root.getClientRects().length) return
    const workspace = panelBudget(this.workspace,this.root,this.containers)
    const first = this.body.firstElementChild
    this.rowHeight = first?.getBoundingClientRect().height || 42
    const total = [...this.body.children].reduce((sum,row)=>sum+row.getBoundingClientRect().height,0)
    // The total scrollable panel height includes its visible body and all chrome,
    // even when the editor reserve makes the outer panel scroll.
    const chrome = Math.max(0,this.root.scrollHeight-this.body.offsetHeight)
    const maximumPanel = Math.max(0,workspace-editorReserve)
    const maxHeight = maximumPanel+'px'
    if (this.root.style.maxHeight !== maxHeight) this.root.style.maxHeight = maxHeight
    this.bounds = sizes(workspace,chrome,this.rowHeight,total,this.state)
    const height = this.bounds.height+'px'
    if (this.body.style.height !== height) this.body.style.height = height
    const gutter = this.body.offsetWidth-this.body.clientWidth
    const gutterWidth = gutter+'px'
    if (this.root.style.getPropertyValue('--gutter') !== gutterWidth) this.root.style.setProperty('--gutter',gutterWidth)
    const overflow = chrome+this.bounds.height > maximumPanel ? 'auto' : 'visible'
    if (this.root.style.overflow !== overflow) this.root.style.overflow = overflow
    this.handle.setAttribute('aria-valuemin',String(this.bounds.minimum))
    this.handle.setAttribute('aria-valuemax',String(this.bounds.maximum))
    this.handle.setAttribute('aria-valuenow',String(this.bounds.height))
    this.handle.setAttribute('aria-valuetext',`${this.bounds.height} pixels of tracks`)
    this.fit.setAttribute('aria-pressed',String(this.state.mode==='fit'))
    this.updateRange()
  }

  updateRange() {
    const total = this.body.childElementCount
    const first = this.body.scrollTop
    const last = first+this.body.clientHeight
    const visible = [...this.body.children].flatMap((row,index) =>
      row.offsetTop < last && row.offsetTop+row.offsetHeight > first ? [index+1] : [])
    const label = visible.length
      ? `Tracks ${visible[0]}–${visible[visible.length-1]} of ${total}${visible.length<total?' · scroll for more':''}`
      : total ? `${total} tracks · scroll panel` : 'No verified tracks'
    if (this.range.textContent !== label) this.range.textContent = label
  }

  dispose() {
    this.cancel()
    this.resizeObserver.disconnect()
    this.mutationObserver.disconnect()
    this.body.removeEventListener('scroll',this.onScroll)
    this.bar.remove()
    this.root.style.removeProperty('max-height')
    this.root.style.removeProperty('overflow')
    this.root.style.removeProperty('--gutter')
    this.body.style.removeProperty('height')
  }
}

module.exports = {PanelResize,sizes,resizeState,panelBudget}
