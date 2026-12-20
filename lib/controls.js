'use strict'

const autoStartKey='tidal-timeline.startOnBoot'

function controls() {
  let menu, selected
  const subscription=atom.config.observe(autoStartKey,value=>{
    const enabled=value===true
    if (menu && selected===enabled) return
    selected=enabled
    menu?.dispose()
    menu=atom.menu.add([{label:'Packages',submenu:[{label:'Tidal Timeline',submenu:[
      {label:'Toggle Timeline',command:'tidal-timeline:toggle'},
      {label:'Enable for This Session',command:'tidal-timeline:enable-for-this-session'},
      {type:'separator'},
      enabled
        ? {label:'Disable Auto-Start',command:'tidal-timeline:disable-auto-start'}
        : {label:'Enable Auto-Start',command:'tidal-timeline:enable-auto-start'},
      {type:'separator'},
      {label:'Diagnostics',command:'tidal-timeline:diagnostics'}
    ]}]}])
  })
  return {dispose(){subscription.dispose(); menu?.dispose()}}
}

module.exports=controls
