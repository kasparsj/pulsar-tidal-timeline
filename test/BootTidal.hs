:show packages

:set -XOverloadedStrings

import Sound.Tidal.Context

import System.Mem (performGC)

tidal <- startStream (defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False}) []

let hush = streamHush tidal

let d1 = streamReplace tidal 1 . (|< orbit 0)

let d2 = streamReplace tidal 2 . (|< orbit 1)

let d3 = streamReplace tidal 3 . (|< orbit 2)

let d4 = streamReplace tidal 4 . (|< orbit 3)

let d5 = streamReplace tidal 5 . (|< orbit 4)

let d6 = streamReplace tidal 6 . (|< orbit 5)

let d7 = streamReplace tidal 7 . (|< orbit 6)

let d8 = streamReplace tidal 8 . (|< orbit 7)

let d9 = streamReplace tidal 9 . (|< orbit 8)

let d10 = streamReplace tidal 10 . (|< orbit 9)

let d11 = streamReplace tidal 11 . (|< orbit 10)

let d12 = streamReplace tidal 12 . (|< orbit 11)

let d13 = streamReplace tidal 13 . (|< orbit 12)

let d14 = streamReplace tidal 14 . (|< orbit 13)

let d15 = streamReplace tidal 15 . (|< orbit 14)

let d16 = streamReplace tidal 16 . (|< orbit 15)

testBootReady <- putStrLn "TIDAL_BOOT_READY"
