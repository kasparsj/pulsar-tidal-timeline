{-# LANGUAGE CPP, OverloadedStrings, GADTs, BangPatterns #-}
-- Compiled with GHC 9.6.7 and stock Tidal 1.10.1 only.
module Timeline
  ( Score, fresh, freshWith, openForBoot, stream, install, sample
#ifdef TIMELINE_TEST
  , Timeline(..), Book(..), Entry(..), observe
#else
  , Timeline
#endif
  ) where

import Sound.Tidal.Context
import Sound.Tidal.Pattern.Types (patternTimeID)
import Control.Concurrent.MVar
import Control.Exception (evaluate, tryJust, SomeException, SomeAsyncException, fromException)
import Control.Monad (unless,guard)
import Data.IORef
import qualified Data.Map.Strict as M
import Data.String (IsString(..))
import System.Mem.StableName
import Data.Char (isAscii,isAlphaNum)
import Control.DeepSeq (force)
import System.Mem.Weak (Weak,mkWeak,deRefWeak)

data Timeline = Timeline Stream Book

stream :: Timeline -> Stream
stream (Timeline st _) = st

data Score = Score !Int !Int String
instance IsString Score where fromString = Score 0 0
instance Stringy Score where deltaContext x y (Score _ _ a) = Score x y a
groups :: TPat String -> Maybe [(String,Int)]
groups (TPat_Seq [TPat_Polyrhythm (Just (TPat_Atom _ 1)) [TPat_Seq xs]]) = do
  guard (not (null xs))
  parts <- mapM group1 xs
  guard (sum [n*c | (_,n,c) <- parts] <= 256)
  return [(a,n) | (a,n,_) <- parts]
  where
    group1 (TPat_Repeat n p) = section n p
    group1 p = section 1 p
    section n p = do
      guard (n>0 && n<=256)
      (a,c) <- atom (0::Int) p
      return (a ++ if n==1 then "" else "!"++show n,n,c)
    atom :: Int -> TPat String -> Maybe (String,Int)
    atom d _ | d>8 = Nothing
    atom _ (TPat_Atom _ a) = Just (a,1)
    atom _ TPat_Silence = Just ("~",1)
    atom _ (TPat_Fast (TPat_Atom _ 2) (TPat_Atom _ a)) = Just (a++"*2",2)
    atom d (TPat_Seq ps) = do
      guard (not (null ps))
      sub <- mapM (atom (d+1)) ps
      return ("["++unwords (map fst sub)++"]",sum (map snd sub))
    atom _ _ = Nothing
groups _ = Nothing
type Parts = [(String,Int)]
type Rows = M.Map Int Parts
type Root = StableName PlayMap
type FX = StableName (ControlPattern -> ControlPattern)
data Entry = Entry !Root !(Weak (Bool,PlayMap)) !Rows
data Book = Book !FX !(IORef (Maybe Entry))
-- Only for streams created here. Never infer identity from an arbitrary global function.
fresh :: IO Timeline
fresh = freshWith (defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False}) []

freshWith :: Config -> [(Target,[OSC])] -> IO Timeline
freshWith config targets = startStream config targets >>= initialize

-- Only the boot path can keep the new ordinary stream on metadata failure.
openForBoot :: Config -> [(Target,[OSC])] -> IO (Stream,Maybe Timeline)
openForBoot config targets = do
  st <- startStream config targets
  let synchronous e = case fromException e :: Maybe SomeAsyncException of
        Just _ -> Nothing
        Nothing -> Just (e :: SomeException)
  result <- tryJust synchronous (initialize st)
  return (st,either (const Nothing) Just result)

initialize st = do
  fx <- readMVar (sGlobalFMV st) >>= makeStableName
  ref <- newIORef Nothing
  return (Timeline st (Book fx ref))
readNames st = do
  r <- tryReadMVar (sPMapMV st) >>= traverse makeStableName
  f <- tryReadMVar (sGlobalFMV st) >>= traverse makeStableName
  return (r,f)

-- Never demand the live map or the witness. Unknown and empty both clear rows.
sample :: Timeline -> IO [(Int, Parts)]
sample = observe (return ())

observe between (Timeline st (Book baseline ref)) = do
  a <- readNames st
  entry <- readIORef ref
  case entry of
    Nothing -> return []
    Just (Entry _ done rows) -> do
      slot <- deRefWeak done
      n <- case slot of
        Just (ok,actual) -> do
          good <- makeStableName True
          receipt <- makeStableName ok
          if good==receipt then Just <$> makeStableName actual else return Nothing
        _ -> return Nothing
      between
      b <- readNames st
      if n/=Nothing && a==(n,Just baseline) && b==a
        then evaluate (force (M.toList rows))
        else return []
-- A separate pure outer thunk can forward only the non-empty stock result.
{-# NOINLINE forward #-}
forward :: Bool -> PlayMap -> PlayMap
forward ok m = if ok then m else M.empty
{-# NOINLINE accepted #-}
accepted :: PlayMap -> Bool
accepted m = not (M.null m)

install :: Timeline -> Int -> Score -> IO ()
install (Timeline st (Book _ ref)) i (Score col line lit) = do
  unless (i>=1 && i<=12 && length (take 4097 lit)<=4096 && all (\c -> isAscii c && (isAlphaNum c || elem c ("<>[]!* ~"::String))) lit) (fail "limits")
  ast <- either (const (fail "parse")) return (parseTPat lit)
  parts <- maybe (fail "unsupported") (evaluate . force) (groups ast)
  let !raw = s (deltaContext col line (toPat ast)) |< orbit (fromIntegral (i-1))
      !key = show i
  !t <- streamGetNow st
  -- mirror Tidal 1.10.1 Process.hs:333-345. No forcing of old map or keys.
  _ <- evaluate (queryArc raw (Arc 0 0))
  let wrapped = withQueryControls (M.union (M.singleton patternTimeID (VR t))) $
                  raw # pS "_id_" (pure key)
      build Nothing = PlayState wrapped False False [wrapped]
      build (Just old) = old {psPattern=wrapped,psHistory=raw:psHistory old}
  modifyMVarMasked_ (sPMapMV st) $ \old -> do
    n <- makeStableName old
    lastEntry <- readIORef ref
    prior <- case lastEntry of
      Nothing -> return M.empty
      Just (Entry pre done rows) -> do
        final <- deRefWeak done >>= traverse (\(_,root) -> makeStableName root)
        return (if n==pre || Just n==final then rows else M.empty)
    let !rows = M.insert i parts prior
    let actual = M.insert key (build (M.lookup key old)) old
        ok = accepted actual
        next = forward ok actual
    cell <- mkWeak actual (ok,actual) Nothing
    initial <- makeStableName actual
    pending <- makeStableName next
    let !entry = Entry pending cell rows
    atomicWriteIORef ref (if pending==initial then Nothing else Just entry)
    return next
