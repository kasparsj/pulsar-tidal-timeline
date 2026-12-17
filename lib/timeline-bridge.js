'use strict'
const fs = require('fs')
const path = require('path')
const {TextDecoder} = require('util')
const {O_RDONLY, O_NOFOLLOW, O_NONBLOCK} = fs.constants
const limits = Object.freeze({transport:4096, tracks:65536})

function privateEntry(stat, directory) {
  if (stat.uid !== process.getuid() ||
      (stat.mode & 0o7777) !== (directory ? 0o700 : 0o600) ||
      !(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1)) {
    throw Error('Unsafe Timeline entry')
  }
}

function same(a, b) {
  if (a.dev !== b.dev || a.ino !== b.ino) throw Error('Timeline entry replaced')
}

// Bind once to the interpreter selected by the caller. Never enumerate sessions.
function bind({root, pid, session}) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || typeof session !== 'string' ||
      !/^p-[1-9][0-9]*-[a-f0-9]{32}$/.test(session) || !session.startsWith('p-'+pid+'-')) {
    throw Error('Invalid Timeline selection')
  }
  if (root !== path.resolve(root)) throw Error('Noncanonical Timeline root')
  const dir = path.join(root, session)
  const pins = [root, dir].map(name => {
    const stat = fs.lstatSync(name)
    privateEntry(stat, true)
    if (fs.realpathSync.native(name) !== name) throw Error('Noncanonical Timeline path')
    return {name, stat}
  })
  async function check() {
    for (const {name, stat} of pins) {
      const current = await fs.promises.lstat(name)
      privateEntry(current, true)
      same(stat, current)
    }
    if (await fs.promises.realpath(dir) !== dir) throw Error('Timeline path changed')
  }
  return async channel => {
    const cap = limits[channel]
    if (!Number.isInteger(cap)) throw Error('Unknown channel')
    const name = path.join(dir, channel+'.json')
    for (let attempt=0; attempt<2; attempt++) {
      await check()
      privateEntry(await fs.promises.lstat(name), false)
      const file = await fs.promises.open(name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
      try {
        const stat = await file.stat()
        // A normal publication can unlink our open inode before fstat.
        // Discard it and validate the replacement from scratch, once.
        if (stat.nlink===0 && attempt===0) continue
        privateEntry(stat, false)
        if (!stat.size || stat.size > cap) throw Error('Timeline size')
        const buffer = Buffer.alloc(stat.size + 1)
        const {bytesRead} = await file.read(buffer, 0, buffer.length, 0)
        if (bytesRead !== stat.size) throw Error('Incomplete Timeline file')
        await check()
        return new TextDecoder('utf-8', {fatal:true}).decode(buffer.subarray(0,bytesRead))
      } finally {
        await file.close()
      }
    }
  }
}
module.exports = {bind, limits}
