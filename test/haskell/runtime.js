'use strict'

const fs = require('node:fs')
const path = require('node:path')

const args = ['-ignore-dot-ghci', '-v0']

// Run the actual post-boot script in a synthetic, silent GHCi session. The
// checks access its internal declarations after retiring its public publisher.
function prepare(cwd, checks) {
  const script = fs.readFileSync('haskell/Timeline.ghci', 'utf8')
  fs.writeFileSync(path.join(cwd, 'Timeline.ghci'),
    script.replace('__TIMELINE_ROOT__', JSON.stringify(cwd)))
  fs.writeFileSync(path.join(cwd, 'pending'), '0123456789abcdef0123456789abcdef', {mode:0o600,flag:'wx'})
  fs.copyFileSync(path.join('test/haskell', checks), path.join(cwd, checks))
  return [
    ':set -package tidal-core',
    ':set -XOverloadedStrings',
    'import Sound.Tidal.Context',
    'tidal <- startStream (defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False}) []',
    ':script Timeline.ghci',
    'import qualified System.Directory as FixtureDirectory',
    'fixtureAccepted <- FixtureDirectory.renameFile "pending" "accepted"',
    'timelineStop',
    ':script ' + checks
  ].join('\n') + '\n'
}

module.exports = {args, prepare}
