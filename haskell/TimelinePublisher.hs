{-# OPTIONS_GHC -O2 #-}
{-# LANGUAGE CPP, BangPatterns, ForeignFunctionInterface #-}
-- The publisher owns two latest-only metadata files for one selected interpreter.
module TimelinePublisher
  ( Publisher, new, start, stop, stats, Metrics(..)
#ifdef TIMELINE_PUBLISHER_TEST
  , newWithHooks, Hooks(..), Channel(..), withinBudget
#endif
  ) where

import qualified Timeline as T
import Sound.Tidal.Context (streamGetNow, streamGetCPS, sConfig, cBeatsPerCycle)
import Control.Concurrent
import Control.Exception
import Control.Monad (unless, when)
import qualified Data.ByteString.Char8 as B
import qualified Data.ByteString.Builder as J
import qualified Data.ByteString.Lazy as BL
import Data.Bits ((.&.))
import Data.IORef
import Data.List (intersperse)
import Data.Time.Clock.POSIX (getPOSIXTime)
import Data.Word (Word64)
import Foreign.C.Error (throwErrnoIfMinus1Retry_)
import Foreign.C.String (CString, withCString)
import Foreign.C.Types (CInt(..))
import GHC.Clock (getMonotonicTimeNSec)
import Numeric (showHex)
import System.CPUTime (getCPUTime)
import System.FilePath (isAbsolute, normalise, splitDirectories)
import System.IO (IOMode(ReadMode), hClose, withBinaryFile)
import System.IO.Error (isDoesNotExistError)
import System.Posix.Files
import System.Posix.IO
import System.Posix.Process (getProcessID)
import System.Posix.Types (Fd(..), CMode(..))
import System.Posix.User (getEffectiveUserID)
import System.Timeout (timeout)

foreign import ccall safe "mkdirat"
  mkdirAt :: CInt -> CString -> CMode -> IO CInt
foreign import ccall safe "renameat"
  renameAt :: CInt -> CString -> CInt -> CString -> IO CInt
foreign import ccall safe "unlinkat"
  unlinkAt :: CInt -> CString -> CInt -> IO CInt

-- POSIX unlinkat uses platform-specific AT_REMOVEDIR. Darwin is the
-- qualified platform for this phase.
removeDirectoryFlag :: CInt
#ifdef darwin_HOST_OS
removeDirectoryFlag = 0x80
#else
removeDirectoryFlag = 0x200
#endif

data Channel = Transport | Tracks deriving (Eq, Show)
data Hooks = Hooks
  { beforeSample :: Channel -> IO ()
  , beforeWrite :: Channel -> IO ()
  }

noHooks :: Hooks
noHooks = Hooks (const (return ())) (const (return ()))

data Metrics = Metrics
  { ticks :: !Integer
  , published :: !Integer
  , skipped :: !Integer
  , sampleFailures :: !Integer
  , writeFailures :: !Integer
  , maxSampleNs :: !Word64
  , maxBytes :: !Int
  , cpuPs :: !Integer
  } deriving (Show)

zero :: Metrics
zero = Metrics 0 0 0 0 0 0 0 0

data Publisher = Publisher T.Timeline FilePath Hooks
  (MVar (Maybe Running)) (IORef Metrics) (IORef Metrics)

data Running = Running Session Worker Worker
data Worker = Worker ThreadId (MVar ())
data Session = Session
  { rootPath :: FilePath
  , rootFd :: Fd
  , sessionName :: String
  , sessionFd :: Fd
  , transportFiles :: ChannelFiles
  , tracksFiles :: ChannelFiles
  }

data ChannelFiles = ChannelFiles
  { finalName :: FilePath
  , finalIdentity :: IORef (Maybe FileStatus)
  , tempName :: FilePath
  , tempIdentity :: IORef (Maybe FileStatus)
  }

new :: T.Timeline -> FilePath -> IO Publisher
new tl root = newWithHooks tl root noHooks

newWithHooks :: T.Timeline -> FilePath -> Hooks -> IO Publisher
newWithHooks tl root hooks =
  Publisher tl root hooks <$> newMVar Nothing <*> newIORef zero <*> newIORef zero

stats :: Publisher -> IO (Metrics, Metrics)
stats (Publisher _ _ _ _ transportMetrics trackMetrics) =
  (,) <$> readIORef transportMetrics <*> readIORef trackMetrics

start :: Publisher -> IO String
start (Publisher tl root hooks state transportMetrics trackMetrics) =
  modifyMVarMasked state $ \active -> case active of
    Just running@(Running session _ _) -> return (Just running, sessionName session)
    Nothing -> do
      session <- createSession root
      (do
        writeIORef transportMetrics zero
        writeIORef trackMetrics zero
        transport <- launch (runWorker tl session hooks Transport transportMetrics)
        -- Keep the same independent 4 Hz deadlines, but avoid launching
        -- both samples and atomic writes in the same scheduling slice.
        tracks <- launch (threadDelay 25000 >> runWorker tl session hooks Tracks trackMetrics)
                    `onException` joinWorker transport
        return (Just (Running session transport tracks), sessionName session))
        `onException` destroySession session

stop :: Publisher -> IO ()
stop (Publisher _ _ _ state _ _) = mask $ \restore -> do
  done <- newEmptyMVar
  active <- takeMVar state
  case active of
    Nothing -> putMVar state Nothing
    Just (Running session transport tracks) -> do
      -- The caller can be interrupted while waiting. The owner still joins
      -- both workers and retires the handle before allowing another start.
      let retire = do
            result <- try (joinWorker transport >> joinWorker tracks >> destroySession session)
            putMVar state Nothing
            putMVar done (result :: Either SomeException ())
      _ <- forkIO retire `onException` putMVar state active
      restore (takeMVar done) >>= either throwIO return

launch :: IO () -> IO Worker
launch action = do
  done <- newEmptyMVar
  tid <- forkIOWithUnmask $ \unmask -> unmask action `finally` putMVar done ()
  return (Worker tid done)

joinWorker :: Worker -> IO ()
joinWorker (Worker tid done) = killThread tid >> readMVar done

-- Follow no path component, hold the root and session descriptors, and use
-- descriptor-relative writes. The caller supplies an existing canonical root.
dirFlags :: OpenFileFlags
dirFlags = defaultFileFlags {directory=True, nofollow=True, cloexec=True}

openDirectoryAt :: Maybe Fd -> FilePath -> IO Fd
openDirectoryAt parent name = openFdAt parent name ReadOnly dirFlags

openRoot :: FilePath -> IO Fd
openRoot root = do
  unless (isAbsolute root && normalise root == root && root /= "/" &&
          all (`notElem` [".",".."]) (splitDirectories root)) $
    fail "Timeline requires a canonical absolute private root"
  descend Nothing (splitDirectories root)
  where
    descend parent [] = maybe (fail "empty root") return parent
    descend parent (name:rest) = do
      fd <- openDirectoryAt parent name
      case rest of
        [] -> return fd
        _ -> bracket (return fd) closeFd $ \current -> descend (Just current) rest

privateDirectory :: Fd -> IO ()
privateDirectory fd = do
  info <- getFdStatus fd
  uid <- getEffectiveUserID
  unless (isDirectory info && fileOwner info == uid &&
          fileMode info .&. 0o7777 == 0o700) $
    fail "Timeline directory must be owned and mode 0700"

sameFile :: FileStatus -> FileStatus -> Bool
sameFile a b = fileID a == fileID b && deviceID a == deviceID b

sameDirectory :: Fd -> Fd -> IO ()
sameDirectory a b = do
  privateDirectory b
  equal <- sameFile <$> getFdStatus a <*> getFdStatus b
  unless equal (fail "Timeline directory identity changed")

newChannel :: FilePath -> IO ChannelFiles
newChannel name =
  ChannelFiles name <$> newIORef Nothing <*> pure (name ++ ".part") <*> newIORef Nothing

randomToken :: IO String
randomToken = withBinaryFile "/dev/urandom" ReadMode $ \h -> do
  bytes <- B.hGet h 16
  unless (B.length bytes == 16) (fail "Timeline random token unavailable")
  return (concatMap hex (B.unpack bytes))
  where hex c = let s = showHex (fromEnum c) "" in if length s == 1 then '0':s else s

createSession :: FilePath -> IO Session
createSession root = bracketOnError (openRoot root) closeFd $ \parent -> do
  privateDirectory parent
  pid <- getProcessID
  token <- randomToken
  let name = "p-" ++ show pid ++ "-" ++ token
  withCString name $ \n -> throwErrnoIfMinus1Retry_ "mkdirat" (mkdirAt (fromIntegral parent) n 0o700)
  bracketOnError (openDirectoryAt (Just parent) name) closeFd $ \fd -> do
    let rollback = bracket (openDirectoryAt (Just parent) name) closeFd $ \current -> do
          sameDirectory fd current
          unlinkNamed parent name removeDirectoryFlag
    (do
      setFdMode fd 0o700
      privateDirectory fd
      transport <- newChannel "transport.json"
      tracks <- newChannel "tracks.json"
      return (Session root parent name fd transport tracks)) `onException` rollback

checkSession :: Session -> IO ()
checkSession session = do
  bracket (openRoot (rootPath session)) closeFd (sameDirectory (rootFd session))
  bracket (openDirectoryAt (Just (rootFd session)) (sessionName session))
    closeFd (sameDirectory (sessionFd session))

trySync :: IO a -> IO (Either SomeException a)
trySync action = tryJust selector action
  where selector e = case fromException e :: Maybe SomeAsyncException of
          Just _ -> Nothing
          Nothing -> Just e

ignoreRecoverable :: IO () -> IO ()
ignoreRecoverable action = do
  _ <- trySync action
  return ()

statusAt :: Fd -> FilePath -> IO (Maybe FileStatus)
statusAt fd name = catchJust isMissing
  (Just <$> bracket (openFdAt (Just fd) name ReadOnly
      defaultFileFlags {nofollow=True, nonBlock=True, cloexec=True})
      closeFd getFdStatus) (\() -> return Nothing)
  where isMissing e = if isDoesNotExistError e then Just () else Nothing

checkOwned :: Fd -> FilePath -> IORef (Maybe FileStatus) -> IO Bool
checkOwned fd name identity = do
  recorded <- readIORef identity
  current <- statusAt fd name
  case (recorded, current) of
    (_, Nothing) -> return False
    (Just a, Just b) | sameFile a b && isRegularFile b && linkCount b == 1 -> return True
    _ -> fail "Timeline file identity changed"

unlinkNamed :: Fd -> FilePath -> CInt -> IO ()
unlinkNamed fd name flags = withCString name $ \n ->
  throwErrnoIfMinus1Retry_ "unlinkat" (unlinkAt (fromIntegral fd) n flags)

removeOwned :: Fd -> FilePath -> IORef (Maybe FileStatus) -> IO ()
removeOwned fd name identity = do
  known <- readIORef identity
  case known of
    Nothing -> return ()
    Just _ -> do
      exists <- checkOwned fd name identity
      when exists (unlinkNamed fd name 0)
      writeIORef identity Nothing

destroySession :: Session -> IO ()
destroySession session = cleanup `finally` (closeFd (sessionFd session) `finally` closeFd (rootFd session))
  where
    cleanup = do
      checkSession session
      let fd = sessionFd session
          remove files = removeOwned fd (tempName files) (tempIdentity files)
                         `finally` removeOwned fd (finalName files) (finalIdentity files)
      remove (transportFiles session) `finally` remove (tracksFiles session)
      checkSession session
      unlinkNamed (rootFd session) (sessionName session) removeDirectoryFlag

-- There is at most one temporary file per worker. Only complete regular files
-- are published. The temp file is never followed or overwritten.
writeFrame :: Session -> ChannelFiles -> B.ByteString -> IO ()
writeFrame session files bytes = mask $ \restore -> do
  checkSession session
  let fd = sessionFd session
      name = tempName files
      identity = tempIdentity files
  removeOwned fd name identity
  (do
    temp <- openFdAt (Just fd) name WriteOnly defaultFileFlags
      {creat=Just 0o600, exclusive=True, nofollow=True, cloexec=True}
    h <- (do
      info <- getFdStatus temp
      writeIORef identity (Just info)
      setFdMode temp 0o600
      fdToHandle temp) `onException` closeFd temp
    restore (B.hPut h bytes) `finally` hClose h
    checkSession session
    tempOwned <- checkOwned fd name identity
    unless tempOwned (fail "Timeline temporary file missing")
    _ <- checkOwned fd (finalName files) (finalIdentity files)
    withCString name $ \from -> withCString (finalName files) $ \to ->
      throwErrnoIfMinus1Retry_ "renameat"
        (renameAt (fromIntegral fd) from (fromIntegral fd) to)
    readIORef identity >>= writeIORef (finalIdentity files)
    writeIORef identity Nothing)
      `onException` ignoreRecoverable (removeOwned fd name identity)

json :: String -> J.Builder
json = J.string8

common :: Session -> Integer -> Integer -> J.Builder
common session sequenceNo sampledAt =
  json "{\"version\":1,\"session\":" <> json (show (sessionName session)) <>
  json ",\"sequence\":" <> J.integerDec sequenceNo <>
  json ",\"sampledAt\":" <> J.integerDec sampledAt

transportBody :: T.Timeline -> IO J.Builder
transportBody tl = do
  let st = T.stream tl
      beats = realToFrac (cBeatsPerCycle (sConfig st)) :: Double
  cycleNo <- (fromRational <$> streamGetNow st) :: IO Double
  cps <- (fromRational <$> streamGetCPS st) :: IO Double
  let bpm = cps * beats * 60
      finite x = not (isNaN x || isInfinite x)
  unless (all finite [cycleNo, bpm, beats] && bpm > 0 && beats > 0) $
    fail "Timeline transport sample invalid"
  return (json ",\"cycle\":" <> J.doubleDec cycleNo <> json ",\"bpm\":" <> J.doubleDec bpm <>
          json ",\"beatsPerCycle\":" <> J.doubleDec beats <> json "}")

type Rows = [(Int, [(String, Int)])]

-- Cache one encoding only. Every publication still requires a fresh proof
-- and full structural equality, including order and repeated sections.
trackBody :: T.Timeline -> IORef (Maybe (Rows, B.ByteString)) -> IO J.Builder
trackBody tl cache = do
  rows <- T.sample tl
  previous <- readIORef cache
  case previous of
    Just (old, bytes) | old == rows -> return (J.byteString bytes)
    _ -> do
      let body = json ",\"tracks\":[" <> commaList (map row rows) <> json "]}"
      bytes <- evaluate (BL.toStrict (J.toLazyByteString body))
      writeIORef cache (Just (rows, bytes))
      return (J.byteString bytes)
  where
    commaList = mconcat . intersperse (json ",")
    row (i, parts) = json "{\"id\":" <> J.intDec i <> json ",\"sections\":[" <>
      commaList (map part parts) <> json "]}"
    -- Timeline's accepted labels contain only restricted ASCII; no escape
    -- sequences are necessary for the JSON strings.
    part (label,duration) = json "[\"" <> json label <> json "\"," <> J.intDec duration <> json "]"

-- A delayed runtime timer may lose the race to an already late sample.
-- Enforce the same deadline at completion, independently of cancellation.
withinBudget :: Word64 -> Word64 -> Bool
withinBudget begin end = end - begin <= 25000000

runWorker :: T.Timeline -> Session -> Hooks -> Channel -> IORef Metrics -> IO ()
runWorker tl session hooks channel metrics = do
  body <- case channel of
    Transport -> return (transportBody tl)
    Tracks -> trackBody tl <$> newIORef Nothing
  getMonotonicTimeNSec >>= loop body 1
  where
    files = if channel == Transport then transportFiles session else tracksFiles session
    cap = if channel == Transport then 4096 else 65536
    period = 250000000
    loop body !sequenceNo !scheduled = do
      cpuStart <- getCPUTime
      sampleStart <- getMonotonicTimeNSec
      sampledAt <- floor . (*1000) <$> getPOSIXTime
      let prefix = common session sequenceNo sampledAt
          encode suffix = do
            let bytes = BL.toStrict (J.toLazyByteString (prefix <> suffix))
            size <- evaluate (B.length bytes)
            unless (size <= cap) (fail "Timeline frame exceeds cap")
            return bytes
      result <- trySync $ timeout 25000 $ beforeSample hooks channel >> body >>= encode
      sampleEnd <- getMonotonicTimeNSec
      let success = case result of
            Right (Just bytes) | withinBudget sampleStart sampleEnd -> Just bytes
            _ -> Nothing
      frame <- case success of
        Just bytes -> return (Just bytes)
        Nothing | channel == Tracks -> Just <$> encode (json ",\"tracks\":[]}")
        Nothing -> return Nothing
      written <- case frame of
        Nothing -> return False
        Just bytes -> do
          outcome <- trySync (beforeWrite hooks channel >> writeFrame session files bytes)
          return (case outcome of Right () -> True; Left _ -> False)
      cpuEnd <- getCPUTime
      end <- getMonotonicTimeNSec
      let next = scheduled + period
          missed = if end > next then (end - next) `div` period + 1 else 0
          target = next + missed * period
          count b = if b then 1 else 0
      atomicModifyIORef' metrics $ \m ->
        (Metrics (ticks m+1) (published m+count written)
          (skipped m+fromIntegral missed)
          (sampleFailures m+count (maybe True (const False) success))
          (writeFailures m+count (maybe False (const (not written)) frame))
          (max (maxSampleNs m) (sampleEnd-sampleStart))
          (max (maxBytes m) (maybe 0 B.length frame))
          (cpuPs m+cpuEnd-cpuStart), ())
      threadDelay (fromIntegral ((target-end) `div` 1000))
      loop body (sequenceNo+1) target
