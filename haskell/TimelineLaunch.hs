module TimelineLaunch (Handle, boot, bootWithWitness, restart, stop) where

import qualified TimelinePublisher as P
import qualified Timeline as T
import System.Mem.StableName (makeStableName)
import Control.Concurrent.MVar
import Control.Exception (bracketOnError, onException, finally, try, throwIO, SomeException)
import Control.Monad (when)
import System.Directory (removeFile)
import System.Environment (getEnv, setEnv)
import System.FilePath ((</>), takeFileName)
import System.IO (openTempFile, hPutStr, hClose)
import System.IO.Error (catchIOError, isDoesNotExistError)
import System.Posix.Files

data Handle = Handle P.Publisher FilePath (MVar (Maybe (FileStatus,String)))

-- A busy restart or different Stream (even in this GHCi) supplies no proof.
bootWithWitness timeline = do
  handle <- boot timeline
  setEnv "TIDAL_STREAM_WITNESS" "1"
  return (handle,witness timeline handle)

witness timeline (Handle _ _ state) candidate = do
  let original = T.stream timeline
  a <- original `seq` makeStableName original
  b <- candidate `seq` makeStableName candidate
  current <- tryReadMVar state
  return $ case current of
    Just (Just (_,session)) | a == b -> session
    _ -> "-"

boot timeline = do
  root <- getEnv "TIDAL_TIMELINE_ROOT"
  publisher <- P.new timeline root
  handle <- Handle publisher root <$> newMVar Nothing
  restart handle
  return handle

-- Only retire the announcement this handle created. Never replace a
-- competing announcement, including one from another boot in this REPL.
withdraw publisher root previous = do
  P.stop publisher
  let path = root </> "selection"
  case previous of
    Nothing -> return ()
    Just (old,_) -> catchIOError (do
      now <- getSymbolicLinkStatus path
      when (fileID old == fileID now && deviceID old == deviceID now)
        (removeFile path)) (\e -> if isDoesNotExistError e then return () else ioError e)

-- Never let modifyMVar restore a retired generation on an exception.
-- Preserve the inode only for retrying an incomplete withdrawal.
change state action = do
  result <- modifyMVarMasked state $ \previous -> do
    outcome <- try (action previous)
    case outcome of
      Left e -> return (fmap (\(status,_) -> (status,"-")) previous, Left (e :: SomeException))
      Right next -> return (next, Right ())
  either throwIO return result

stop (Handle publisher root state) = change state $ \previous ->
  withdraw publisher root previous >> return Nothing

restart (Handle publisher root state) = change state $ \previous -> do
  withdraw publisher root previous
  session <- P.start publisher
  let announce = bracketOnError (openTempFile root "selection.tmp")
        (\(name,h) -> hClose h `finally` removeFile name) $ \(name,h) -> do
          hPutStr h (takeFileName root ++ " " ++ session)
          hClose h
          status <- getSymbolicLinkStatus name
          createLink name (root </> "selection")
          removeFile name
          return (Just (status,session))
  announce `onException` P.stop publisher
