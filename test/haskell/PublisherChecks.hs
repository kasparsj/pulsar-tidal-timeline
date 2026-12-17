{-# LANGUAGE OverloadedStrings #-}
module PublisherChecks where

import qualified Timeline as T
import qualified TimelinePublisher as P
import Sound.Tidal.Context
import Control.Concurrent
import qualified Control.Exception as E
import Control.Monad (unless, forM_, replicateM_)
import Data.Bits ((.&.))
import Data.IORef
import qualified Data.Map.Strict as M
import Data.List (isInfixOf, sort)
import Data.String (fromString)
import GHC.Clock (getMonotonicTimeNSec)
import System.CPUTime (getCPUTime)
import System.Directory
import System.FilePath ((</>))
import System.Mem (performGC)
import System.Mem.StableName (makeStableName)
import System.Mem.Weak (Weak, mkWeakPtr, deRefWeak)
import System.Posix.Files
import System.Posix.Process (getProcessID)
import System.Posix.User (getEffectiveUserID)
import System.Timeout (timeout)

check :: String -> Bool -> IO ()
check label ok = unless ok (fail ("FAIL " ++ label)) >> putStrLn ("PASS " ++ label)

waitFor :: String -> IO Bool -> IO ()
waitFor label predicate = do
  result <- timeout 2000000 loop
  check label (result == Just ())
  where loop = do
          ok <- predicate
          unless ok (threadDelay 5000 >> loop)

trackPath, transportPath :: FilePath -> FilePath
trackPath dir = dir </> "tracks.json"
transportPath dir = dir </> "transport.json"

fileText :: FilePath -> IO String
fileText name = do
  result <- E.try (readFile name >>= E.evaluate . forceString) :: IO (Either E.IOException String)
  return (either (const "") id result)
  where forceString s = length s `seq` s

rows :: FilePath -> String -> IO Bool
rows dir needle = isInfixOf needle <$> fileText (trackPath dir)

isPrivate :: FilePath -> Bool -> IO Bool
isPrivate path directory = do
  st <- getSymbolicLinkStatus path
  uid <- getEffectiveUserID
  return (fileOwner st == uid && fileMode st .&. 0o7777 == (if directory then 0o700 else 0o600) &&
    if directory then isDirectory st else isRegularFile st && linkCount st == 1)

separate :: T.Timeline -> IO T.Timeline
separate (T.Timeline st b) = do
  mv <- newMVar M.empty
  return (T.Timeline st {sPMapMV=mv} b)

{-# NOINLINE weakPattern #-}
weakPattern :: Stream -> IO (Weak ControlPattern)
weakPattern st = do
  m <- readMVar (sPMapMV st)
  p <- E.evaluate (psPattern (m M.! "1"))
  mkWeakPtr p Nothing

checks :: IO ()
checks = do
  check "late result rejected even if timer did not fire"
    (P.withinBudget 1 25000001 && not (P.withinBudget 1 25000002) &&
      not (P.withinBudget 0 101989000))
  base <- canonicalizePath =<< getCurrentDirectory
  let root = base </> "ipc"
  createDirectory root
  setFileMode root 0o700
  tl <- T.fresh >>= separate
  let st = T.stream tl
      mv = sPMapMV st
      known dir = rows dir "\"sections\":[[\"bd!8\",8]]"
      empty dir = rows dir "\"tracks\":[]"
      install = T.install tl 1 "<bd!8>"
      demand = readMVar mv >>= E.evaluate . M.size
      pubCount pub selector = selector <$> P.stats pub
  p <- P.new tl root
  install
  -- In this detached stream only the test's explicit control demands the
  -- map. The publisher must never force the weak pending witness.
  heldBefore <- readMVar mv >>= makeStableName
  session <- P.start p
  let dir = root </> session
  waitFor "pending published empty" (empty dir)
  threadDelay 300000
  heldAfter <- readMVar mv >>= makeStableName
  check "pending identity unchanged" (heldBefore == heldAfter)
  empty dir >>= check "no observer demand"
  _ <- demand
  waitFor "controlled demand published" (known dir)
  weak <- weakPattern st
  held <- takeMVar mv
  waitFor "busy first subsequent sample empty" (empty dir)
  t0 <- pubCount p (P.published . fst)
  threadDelay 300000
  t1 <- pubCount p (P.published . fst)
  check "busy metadata keeps transport" (t1 > t0)
  putMVar mv held
  waitFor "busy release restores structure" (known dir)
  _ <- swapMVar mv M.empty
  waitFor "removed map clears structure" (empty dir)
  replicateM_ 3 (performGC >> threadDelay 30000)
  deRefWeak weak >>= check "publisher does not retain removed pattern" . maybe True (const False)
  P.stop p
  doesPathExist dir >>= check "first stop removes session" . not

  -- Normal 4 Hz windows, exact modes and idempotent Start/Stop.
  install >> demand
  forM_ [1..10::Int] $ \i -> do
    name <- P.start p
    again <- P.start p
    let current = root </> name
    check "idempotent start" (again == name)
    check "new generation" (name /= session)
    waitFor "both snapshots published" $ do
      (a,b) <- P.stats p
      return (P.published a >= 2 && P.published b >= 2)
    whenFirst i (threadDelay 1000000)
    allPrivate <- and <$> sequence [isPrivate current True,
      isPrivate (transportPath current) False, isPrivate (trackPath current) False]
    check "private directory and files" allPrivate
    stats <- P.stats p
    putStrLn ("METRICS normal " ++ show i ++ " " ++ show stats)
    let (a,b) = stats
        cpuMs = fromIntegral (P.cpuPs a + P.cpuPs b) /
          (fromIntegral (min (P.ticks a) (P.ticks b)) * 1000000000) :: Double
    check "normal aggregate CPU <= 10ms/tick" (cpuMs <= 10)
    check "normal sample wall <= 25ms" (max (P.maxSampleNs a) (P.maxSampleNs b) <= 25000000)
    check "normal sizes and errors" (P.maxBytes a <= 4096 && P.maxBytes b <= 65536 &&
      all (==0) [P.sampleFailures a,P.sampleFailures b,P.writeFailures a,P.writeFailures b])
    if i == 1 then check "sustained 4Hz/pair" (all (\x -> x >= 5 && x <= 7) [P.published a,P.published b]) else return ()
    listing <- sort <$> listDirectory current
    check "latest only" (all (`elem` ["tracks.json","transport.json","tracks.json.part","transport.json.part"]) listing)
    before <- getMonotonicTimeNSec
    P.stop p >> P.stop p
    after <- getMonotonicTimeNSec
    putStrLn ("STOP_NS " ++ show (after-before))
    check "stop <= 2 seconds" (after-before <= 2000000000)
    listDirectory root >>= check "clean session exit" . null
    threadDelay 10000
    stopped <- P.stats p
    threadDelay 30000
    settled <- P.stats p
    check "both workers retired" (show stopped == show settled)
  -- A dense 12 x 256-section fixture exercises the bounded encoder. These
  -- signatures query only deliberately constructed detached test patterns.
  let dense = fromString ("<" ++ unwords (replicate 256 "bd") ++ ">")
      signature m = M.map (\v -> (psMute v, psSolo v, sig (psPattern v), map sig (psHistory v))) m
      sig pat = [(whole e, part e, value e, context e) | e <- queryArc pat (Arc 0 2)]
  _ <- swapMVar mv M.empty
  forM_ [1..12] (\i -> T.install tl i dense)
  _ <- demand
  musicalBefore <- signature <$> readMVar mv
  denseIdentity <- readMVar mv >>= makeStableName
  denseName <- P.start p
  let denseDir = root </> denseName
  waitFor "all dense tracks published" (rows denseDir "\"id\":12")
  threadDelay 1250000
  denseStats <- P.stats p
  putStrLn ("METRICS dense " ++ show denseStats)
  let (da,db) = denseStats
      denseCpuMs = fromIntegral (P.cpuPs da + P.cpuPs db) /
        (fromIntegral (min (P.ticks da) (P.ticks db)) * 1000000000) :: Double
  check "dense CPU <= 10ms/tick target" (denseCpuMs <= 10)
  check "dense sampling budget and cap" (max (P.maxSampleNs da) (P.maxSampleNs db) <= 25000000 &&
      P.maxBytes db > 20000 && P.maxBytes db <= 65536 && P.sampleFailures db == 0)
  denseIdentityAfter <- readMVar mv >>= makeStableName
  musicalAfter <- signature <$> readMVar mv
  check "observer leaves accepted map and controlled music unchanged"
    (denseIdentity == denseIdentityAfter && musicalBefore == musicalAfter)
  P.stop p
  _ <- swapMVar mv M.empty
  _ <- install >> demand

  -- A real substituted file cannot be followed, overwritten or removed as
  -- publisher-owned. Removing the obstruction lets the next tick recover.
  name <- P.start p
  let current = root </> name
      target = trackPath current
      sentinel = base </> "sentinel"
  waitFor "write fault initial" (known current)
  writeFile sentinel "untouched"
  removeFile target
  createSymbolicLink sentinel target
  waitFor "write error observed" ((>0) <$> pubCount p (P.writeFailures . snd))
  fileText sentinel >>= check "symlink target untouched" . (=="untouched")
  beforeFault <- pubCount p (P.published . fst)
  threadDelay 300000
  afterFault <- pubCount p (P.published . fst)
  check "write failure keeps transport" (afterFault > beforeFault)
  removeFile target
  waitFor "write failure recovered" (known current)
  -- Simulated slow IO and faulty sampling hooks use the same worker loops.
  P.stop p
  delayed <- newIORef False
  sampleFault <- newIORef False
  sampleDelay <- newIORef False
  let beforeWrite ch = whenTracks ch $ do
        stall <- readIORef delayed
        if stall then threadDelay 1200000 else return ()
      beforeSample ch = whenTracks ch $ do
        slow <- readIORef sampleDelay
        if slow then threadDelay 100000 else return ()
        fault <- readIORef sampleFault
        if fault then fail "test metadata failure" else return ()
  q <- P.newWithHooks tl root (P.Hooks beforeSample beforeWrite)
  faultName <- P.start q
  let faultDir = root </> faultName
  waitFor "fault test initial" (known faultDir)
  writeIORef sampleFault True
  waitFor "metadata fault emits empty" (empty faultDir)
  writeIORef sampleFault False
  waitFor "metadata fault recovered" (known faultDir)
  writeIORef sampleDelay True
  waitFor "metadata timeout emits empty" (empty faultDir)
  writeIORef sampleDelay False
  waitFor "metadata timeout recovered" (known faultDir)
  writeIORef delayed True
  trackBefore <- pubCount q (P.published . snd)
  transportBefore <- pubCount q (P.published . fst)
  threadDelay 1000000
  trackAfter <- pubCount q (P.published . snd)
  transportAfter <- pubCount q (P.published . fst)
  check "slow write does not backlog or delay transport"
    (trackAfter <= trackBefore+1 && transportAfter >= transportBefore+3)
  writeIORef delayed False
  waitFor "slow write skips ticks" ((>0) <$> pubCount q (P.skipped . snd))
  waitFor "slow write recovered" (known faultDir)
  faultMetrics <- P.stats q
  putStrLn ("METRICS faults " ++ show faultMetrics)
  check "metadata fault and timeout counted" (P.sampleFailures (snd faultMetrics) >= 2)
  writeIORef delayed True
  threadDelay 300000
  beforeStop <- getMonotonicTimeNSec
  P.stop q
  afterStop <- getMonotonicTimeNSec
  putStrLn ("STOP_SLOW_NS " ++ show (afterStop-beforeStop))
  check "stop interrupts slow write" (afterStop-beforeStop <= 2000000000)
  listDirectory root >>= check "fault cleanup" . null

  -- A private root and session may fail closed after external substitution.
  let symlinkRoot = base </> "linked-ipc"
  createSymbolicLink root symlinkRoot
  invalid <- P.new tl symlinkRoot
  startResult <- E.try (P.start invalid) :: IO (Either E.IOException String)
  check "root symlink rejected" (either (const True) (const False) startResult)
  setFileMode root 0o755
  modeResult <- E.try (P.start p) :: IO (Either E.IOException String)
  check "nonprivate root rejected" (either (const True) (const False) modeResult)
  setFileMode root 0o700
  guardedName <- P.start p
  let guarded = root </> guardedName
      moved = root </> "moved"
  waitFor "guarded initial" (known guarded)
  renameDirectory guarded moved
  createDirectory guarded
  setFileMode guarded 0o700
  writeFile (guarded </> "foreign") "foreign"
  waitFor "directory substitution detected" ((>0) <$> pubCount p (P.writeFailures . snd))
  stopped <- E.try (P.stop p) :: IO (Either E.IOException ())
  check "unsafe cleanup reported" (either (const True) (const False) stopped)
  P.stop p
  listDirectory guarded >>= check "foreign directory preserved" . (==["foreign"])
  fileText (guarded </> "foreign") >>= check "foreign content preserved" . (=="foreign")
  let freshRoot = base </> "interrupted"
  createDirectory freshRoot
  setFileMode freshRoot 0o700
  entered <- newEmptyMVar
  let hold ch = whenTracks ch $ E.uninterruptibleMask_ (putMVar entered () >> threadDelay 150000)
  interrupted <- P.newWithHooks tl freshRoot (P.Hooks (const (return ())) hold)
  old <- P.start interrupted
  takeMVar entered
  caller <- forkIO (P.stop interrupted)
  threadDelay 20000
  killThread caller
  next <- P.start interrupted
  check "cancelled stop cannot reuse retired session" (old /= next)
  P.stop interrupted
  listDirectory freshRoot >>= check "interrupted stop cleans both sessions" . null
  putStrLn "DONE checks"
  where
    whenFirst i action = if i == 1 then action else return ()
    whenTracks channel action = if channel == P.Tracks then action else return ()

death :: IO ()
death = do
  root <- canonicalizePath =<< getCurrentDirectory
  tl <- T.fresh
  p <- P.new tl root
  T.install tl 1 "<bd!8>"
  session <- P.start p
  writeFile "selection" session
  getProcessID >>= writeFile "pid" . show
  threadDelay 20000000

-- One process-wide window avoids double-counting concurrent worker CPU.
benchmark :: IO ()
benchmark = do
  root <- canonicalizePath =<< getCurrentDirectory
  tl <- T.fresh >>= separate
  let dense = fromString ("<" ++ unwords (replicate 256 "bd") ++ ">")
  forM_ [1..12] (\i -> T.install tl i dense)
  _ <- readMVar (sPMapMV (T.stream tl)) >>= E.evaluate . M.size
  p <- P.new tl root
  name <- P.start p
  writeFile "selection.tmp" name
  renameFile "selection.tmp" "selection"
  waitFor "reader attached" (doesFileExist "attached")
  begin <- getCPUTime
  (t0,r0) <- P.stats p
  threadDelay 2500000
  (t1,r1) <- P.stats p
  end <- getCPUTime
  let counts = [end-begin,P.published t1-P.published t0,P.published r1-P.published r0]
  writeFile "cpu.tmp" (show counts)
  renameFile "cpu.tmp" "cpu"
  P.stop p
