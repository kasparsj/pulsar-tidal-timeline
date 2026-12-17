'use strict'

// Keep every command a single line. tidalcycles splits spaced boot paths
// on blank lines, while simple paths go through GHCi's :script.
function boot(config = '(defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False})', targets = '[]') {
  const commands = [
    ':set -XOverloadedStrings',
    'import Sound.Tidal.Context',
    'import qualified Sound.Tidal.Transition as Trans',
    'import qualified System.Environment as TLEnv',
    'tlRoot <- TLEnv.lookupEnv "TIDAL_TIMELINE_ROOT"',
    'let tlWhenReady line = return (maybe "" (const line) tlRoot) :: IO String',
    ':cmd tlWhenReady "import qualified Timeline as TL"',
    ':cmd tlWhenReady "import qualified TimelineLaunch as TLLaunch"',
    `let timelineConfig = ${config}`,
    `let timelineTargets = ${targets}`,
    // Shadow a lazy fallback action only if the compiled helper imported.
    // Exactly one action runs. Publisher failure cannot undo ordinary bindings.
    'let timelineOpen = (\\s -> (s,Nothing :: Maybe ())) <$> startStream timelineConfig timelineTargets',
    ':cmd tlWhenReady "let timelineOpen = TL.openForBoot timelineConfig timelineTargets"',
    '(tidal,tlResult) <- timelineOpen',
    'let p = streamReplace tidal',
    'let hush = streamHush tidal',
    'let only = (hush >>)',
    'let once = streamOnce tidal',
    'let asap = once',
    'let setcps = asap . cps',
    'let panic = hush >> once (sound "superpanic")',
    'let all = streamAll tidal',
    'let getState = streamGet tidal',
    ...['list','mute','unmute','unmuteAll','unsoloAll','solo','unsolo','first','nudgeAll',
      'resetCycles','setCycle','getcps','getnow','setI','setF','setS','setR','setB']
      .map(name=>`let ${name} = stream${name[0].toUpperCase()+name.slice(1)} tidal`),
    'let xfade i = transition tidal True (Trans.xfadeIn 4) i',
    'let forId i t = transition tidal False (Trans.mortalOverlay t) i',
    ...['xfadeIn t','histpan t','wait t','waitT f t','jump','jumpIn t',"jumpIn' t",
      'jumpMod t',"jumpMod' t p",'mortal lifespan release','interpolate','interpolateIn t',
      'clutch','clutchIn t','anticipate','anticipateIn t'].map(expr=>{
      const [name,...args] = expr.split(' ')
      return `let ${name} i ${args.join(' ')} = transition tidal True (Trans.${expr}) i`
    }),
    ...Array.from({length:16},(_,i)=>`let d${i+1} = p ${i+1}`+(i<12?` . (|< orbit ${i})`:'')),
    'let tlWithStream line = return (maybe "" (const line) tlResult) :: IO String',
    ':cmd tlWithStream "let Just timeline = tlResult"',
    ...Array.from({length:12},(_,i)=>`:cmd tlWithStream "let t${i+1} = TL.install timeline ${i+1}"`),
    'default (Pattern String, Integer, Double)',
    ':cmd tlWithStream "(timelinePublisher,tidalStreamWitnessV1) <- TLLaunch.bootWithWitness timeline"',
    ':set prompt "tidal> "',
    ':set prompt-cont ""'
  ]
  return commands.join('\n\n')
}
// Only closed choices and finite numbers may cross the settings boundary.
function profile(options = {}) {
  const schema = require('../package.json').configSchema
  if (!options || typeof options!=='object' || Array.isArray(options) ||
      Object.keys(options).some(k=>!Object.hasOwn(schema,k))) throw Error('Invalid boot settings')
  const values = Object.fromEntries(Object.entries(schema).map(([k,s])=>[k,s.default]))
  const {profile,destination,port,beatsPerCycle,latency} = Object.assign(values,options)
  if (!schema.profile.enum.includes(profile)) throw Error('Choose Silent or SuperDirt')
  if (destination!=='127.0.0.1') throw Error('Destination must be 127.0.0.1')
  if (!Number.isInteger(port) || port<1024 || port>65535) throw Error('Use a UDP port from 1024 to 65535')
  if (!Number.isInteger(beatsPerCycle) || beatsPerCycle<1 || beatsPerCycle>64)
    throw Error('Use 1–64 whole beats per cycle')
  if (!Number.isFinite(latency) || latency<0 || latency>2) throw Error('Use 0–2 seconds latency')
  const config = `(defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False,cBeatsPerCycle=${beatsPerCycle}})`
  // No second (scsynth) port, handshake or listener. Keep stock scheduling and Named arguments.
  const targets = profile==='Silent' ? '[]' :
    `[(superdirtTarget {oAddress="127.0.0.1",oPort=${port},oLatency=${latency},oHandshake=False,oBusPort=Nothing},[superdirtShape])]`
  return boot(config,targets)
}
module.exports = Object.assign(boot,{profile})
