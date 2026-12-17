{-# LANGUAGE OverloadedStrings, GADTs #-}
module Checks where
import Timeline
import Sound.Tidal.Context hiding (sig,scan)
import Sound.Tidal.ID (ID(..))

import Control.Concurrent.MVar
import Control.Exception (evaluate)
import Data.IORef
import qualified Data.Map.Strict as M
import Data.String (fromString)
import Control.Concurrent (forkIO,threadDelay)
import qualified Control.Exception as E
import qualified Data.Map.Lazy as L
import System.Mem (performGC)
import System.Mem.Weak (deRefWeak,mkWeakPtr)
import Data.List (isInfixOf)
detached st = do
  mv <- newMVar M.empty
  return st {sPMapMV=mv}
readMap = readMVar . sPMapMV
check :: String -> Bool -> IO ()
check label ok = if ok then putStrLn ("PASS "++label) else fail ("FAIL "++label)
a1 = "<bd!8 bd*2!4 [bd sd]!8>"
a2 = "<cp!4 hh!4>"
a3 = "<arpy!8 sn!8>"
a4 = "<rim!4 clap!4>"
score :: String -> Score
score = fromString
ordinary st i txt = streamReplace st (ID (show (i::Int))) (s (fromString txt) |< orbit (fromIntegral (i-1)))
-- Controlled oracles only.
sig p = [(whole e,part e,contextPosition (context e),value e,show (value e)) | e <- queryArc p (Arc 0 40)]
signature v = (psMute v,psSolo v,sig (psPattern v),map sig (psHistory v))
equal label x y = do
  l <- readMap x
  r <- readMap y
  check label (M.map signature l == M.map signature r && sig (playStack l)==sig (playStack r))
attempt :: IO a -> IO (Either E.SomeException a)
attempt = E.try
waitFor b st keys = go (120::Int) where
  go i = do
    r <- sample (Timeline st b)
    if map fst r==keys || i==0 then return r else threadDelay 5000 >> go (i-1)
report label b st keys = do
  r <- waitFor b st keys
  print (label::String,r)
  check label (map fst r==keys)
matrix = do
  Timeline x b <- fresh
  y <- detached x
  let put i txt = do
        install (Timeline x b) i (deltaContext 3 2 (score txt))
        streamReplace y (ID (show i)) (s (deltaContext 3 2 (fromString txt)) |< orbit (fromIntegral (i-1)))
      see label keys = report label b x keys >> equal (label++" oracle") x y
      both f=f x >> f y
      all3=put 1 a1 >> put 2 a2 >> put 3 a3
      lose label=do
        sample (Timeline x b) >>= check (label++" immediate") . null
        threadDelay 95000
        see label []
  all3
  see "three" [1,2,3]
  sample (Timeline x b) >>= check "periods" . (==[[8,4,8],[4,4],[8,8]]) . map (map snd . snd)
  readMap x >>= print . M.map (\v->(length (sig (psPattern v)),head (sig (psPattern v))))
  mapM_ (\txt -> attempt (install (Timeline x b) 1 (score txt)) >>= check "rejected" . either (const True) (const False)) ["<bad?","<bad","<bd!999>"]
  bad<-attempt (streamReplace x 1 ((s "xx") {query= \_ -> error "invalid at zero"}))
  check "failed ordinary" (either (const True) (const False) bad)
  see "failures retained" [1,2,3]
  mapM_ (put 1) (a1:a1:take 40 (cycle [a4,a1]))
  performGC
  see "42 and GC" [1,2,3]
  both (\q->ordinary q 4 "xx")
  lose "unrelated d4"
  put 1 a1
  see "rearm only 1" [1]
  put 2 a2 >> put 3 a3
  see "rebuild" [1,2,3]
  both (\q->ordinary q 1 a1)
  lose "same text d1"
  all3 >> see "before flags" [1,2,3]
  both (\q->streamMute q 1 >> streamSolo q 1 >> streamSolo q 2)
  lose "flags"
  put 1 a4 >> see "muted solo edit structure only" [1]
  both (\q->streamUnmuteAll q >> streamUnsoloAll q)
  lose "reset flags"
  put 3 a3 >> see "before transition" [3]
  both (\q->transition q False (\_ _->s "tx") 3 (s "next"))
  lose "transition"
  put 2 a2 >> see "before silence" [2]
  both (\q->streamSilence q 2)
  lose "silence"
  all3 >> see "before removal" [1,2,3]
  both (\q->modifyMVar_ (sPMapMV q) (return . M.delete "1"))
  lose "removed"
  put 2 a2 >> see "before hush" [2]
  both streamHush
  lose "hush"
  put 1 a1 >> see "after hush" [1]
  streamAll x (slow 2)
  sample (Timeline x b) >>= check "global unknown" . null
  install (Timeline x b) 2 (score a2)
  threadDelay 120000
  sample (Timeline x b) >>= check "no rearm with transform" . null
  putStrLn "DONE matrix"
faults = do
  Timeline real b <- fresh
  st <- detached real
  let v=sPMapMV st
      none label=sample (Timeline st b) >>= check label . null
      forceRoot=readMap st >>= evaluate . M.size
      put=install (Timeline st b) 1 (score a1)
      poison=PlayState (error "PAT") (error "MUTE") (error "SOLO") (error "HIST")
      test label m=swapMVar v m >> none label
  put
  none "before demand"
  performGC
  none "pending after GC"
  _<-forceRoot
  report "after natural demand" b st [1]
  performGC >> performGC
  report "evaluated through GC" b st [1]
  held<-takeMVar v
  none "busy"
  putMVar v held
  oldFX<-takeMVar (sGlobalFMV st)
  none "busy global"
  putMVar (sGlobalFMV st) oldFX
  test "lazy spine" (error "SPINE")
  test "key entry" (L.singleton ('a':error "KEY") (error "ENTRY"))
  test "flags pattern history" (L.singleton "1" poison)
  put
  none "unforced helper on poison"
  _<-forceRoot
  report "structure only, no flag/history query" b st [1]
  streamReplace st (ID ('1':error "STOCK_KEY_TAIL")) (s "bad")
  none "ordinary deferred key"
  install (Timeline st b) 2 (score a2)
  none "helper leaves deferred key alone"
  result<-attempt forceRoot
  check "controlled witness forced key" (either (isInfixOf "STOCK_KEY_TAIL" . show) (const False) result)
  none "faulted thunk"
  performGC
  none "faulted thunk after GC"
  _<-swapMVar v M.empty
  put
  _<-forceRoot
  report "recovered" b st [1]
  putStrLn "DONE faults"
delayed = do
  Timeline st b<-fresh
  control<-detached st
  let put i txt=install (Timeline st b) i (score txt) >> ordinary control i txt
      ok=s "late"
      bad=ok {query= \q -> if start (arc q)>=100 then error "late-rollback" else query ok q}
  put 1 a1 >> put 2 a2 >> put 3 a3
  report "prior" b st [1,2,3]
  streamReplace st 1 bad >> streamReplace control 1 bad
  put 2 a4
  report "before" b st [2]
  streamSetCycle st 100
  threadDelay 750000
  setPreviousPatternOrSilence (sPMapMV control)
  equal "stock multi-key rollback" st control
  readMap st >>= print . M.map (take 1 . sig . psPattern)
  report "after rollback" b st []
  put 2 a2
  report "only new helper" b st [2]
  equal "after recovery" st control
  putStrLn "DONE delayed"
races = do
  Timeline st b<-fresh
  let put=install (Timeline st b) 1 (score a1)
      d=ordinary st 1 "xx"
      launch act=do
        a<-newEmptyMVar
        _<-forkIO (attempt act >>= putMVar a)
        return (takeMVar a >>= either E.throwIO return)
  put
  report "before overlap" b st [1]
  startGate<-newEmptyMVar
  done<-newEmptyMVar
  w<-launch (takeMVar startGate >> d >> putMVar done ())
  observe (putMVar startGate () >> takeMVar done) (Timeline st b) >>= check "overlap" . null
  w
  h<-launch (mapM_ (const put) [1..80::Int])
  o<-launch (mapM_ (const d) [1..80::Int])
  h >> o
  threadDelay 150000
  m<-readMap st
  let p=m M.! "1"
      trusted="bd" `isInfixOf` show (head (sig (psPattern p)))
  check "162 inserts" (length (psHistory p)==162)
  report "settled winner" b st (if trusted then [1] else [])
  d >> put
  report "helper-last" b st [1]
  put >> d
  threadDelay 120000
  report "ordinary-last" b st []
  putStrLn "DONE races"
{-# NOINLINE weakSetup #-}
weakSetup st b=do
  install (Timeline st b) 1 (score a1)
  m<-readMap st >>= evaluate
  p<-evaluate (psPattern (m M.! "1"))
  weak<-mkWeakPtr p Nothing
  performGC
  deRefWeak weak >>= check "pattern alive" . maybe False (const True)
  report "before drop" b st [1]
  _<-swapMVar (sPMapMV st) M.empty
  return weak
retention=do
  Timeline live b@(Book _ ref)<-fresh
  st<-detached live
  weak<-weakSetup st b
  performGC >> threadDelay 30000 >> performGC
  deRefWeak weak >>= check "dropped pattern collectable" . maybe True (const False)
  Just (Entry _ cell rows)<-readIORef ref
  deRefWeak cell >>= check "dropped map collectable" . maybe True (const False)
  check "metadata still held" (M.size rows==1)
  mapM_ (\i->mapM_ (const (install (Timeline st b) i (score a2))) [1..4::Int]) [1..12]
  sample (Timeline st b) >>= check "all pending" . null
  readMap st >>= evaluate . M.size
  performGC
  report "12 slots" b st [1..12]
  putStrLn "DONE retention"

-- Only these known inputs may be queried. No editor sample depends on this.
musical = do
  tl@(Timeline x b) <- fresh
  y <- detached x
  let put (i,txt) = install tl i (score txt) >> ordinary y i txt
  mapM_ put [(1,a1),(2,a2),(3,a3)]
  report "natural before oracle" b x [1,2,3]
  equal "stock [0,40)" x y
  m <- readMap x
  let pats = map psPattern (M.elems m)
      sounds p a = map (M.lookup "s" . value) (queryArc p (Arc a (a+1)))
      at a = map (flip sounds a) pats
      names = map (map (Just . VS))
  check "64 40 40" (map (length . sig) pats == [64,40,40])
  check "boundaries" (map at [7,8,11,12,19,20] == map names
    [[["bd"],["hh"],["arpy"]],[["bd","bd"],["cp"],["sn"]],
     [["bd","bd"],["cp"],["sn"]],[["bd","sd"],["hh"],["sn"]],
     [["bd","sd"],["cp"],["arpy"]],[["bd"],["hh"],["arpy"]]])
  let phase cps = do
        streamSetCPS x cps
        streamSetCycle x 13.25
        threadDelay 500000
        now <- streamGetNow x
        rate <- streamGetCPS x
        print (fromRational now :: Double,rate,cps)
        check ("tempo " ++ show cps) (abs (rate-cps)<0.001 && now>13 && now<14)
        let slice p = [(whole e,part e,context e,value e) | e<-queryArc p (Arc now (now+1))]
        ref <- readMap y
        check "fractional stock" (all (not . null . slice) pats &&
          map slice pats == map (slice . psPattern) (M.elems ref))
        report "tempo structure" b x [1,2,3]
  mapM_ phase [0.5,1.25]
  putStrLn "DONE musical"
