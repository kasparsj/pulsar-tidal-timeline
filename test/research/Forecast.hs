{-# LANGUAGE OverloadedStrings #-}

-- Synthetic Tidal queries only. No stream, boot script, score or output target.
module Main (main) where

import Control.Monad (unless)
import Data.List (mapAccumL, sortOn)
import qualified Data.Map.Strict as Map
import Data.Ratio ((%))
import Sound.Tidal.Context
  ( Arc, ArcF (Arc, start, stop), ControlPattern, EventF (part, value, whole)
  , State (State, arc), Value (VI, VS, VState), ValueMap, eventHasOnset
  , fast, pattern, query, queryArc, resolveState, rotR, s, slowcat
  )

check :: String -> Bool -> IO ()
check label ok = do
  unless ok (fail label)
  putStrLn ("PASS " ++ label)

-- Cover the same 160 cycles with two query partitions. These are illustrative
-- intervals, not a simulation of a particular scheduler or tempo.
intervals :: Integer -> [Arc]
intervals n = [Arc (i % n) ((i + 1) % n) | i <- [0 .. 160 * n - 1]]

onsets :: ControlPattern -> [Arc] -> [Rational]
onsets p arcs =
  [ start w | a <- arcs, e <- queryArc p a, eventHasOnset e, Just w <- [whole e] ]

-- The rate is captured when constructing the pattern. It is invisible to the
-- first 80 cycles of sample names, whole arcs and clipped parts.
captured :: Rational -> ControlPattern
captured rate = slowcat (replicate 80 (s "bd*3") ++
                         replicate 80 (fast (pure rate) (s "sd")))

samples :: ControlPattern -> Arc -> [(Maybe Arc, Arc, String)]
samples p a =
  [(whole e, part e, name) | e <- queryArc p a, Just (VS name) <- [Map.lookup "s" (value e)]]

-- A pure pattern may inspect the requested arc before choosing a rhythm.
adaptive :: ControlPattern
adaptive = pattern $ \st ->
  let a = arc st
  in query (if stop a - start a > 1/2 then s "x*2" else s "x*4") st

counter :: ControlPattern
counter = pattern $ \st ->
  [e {value = Map.insert "step" (VState increment) (value e)} | e <- query (s "x*2") st]
  where
    increment m =
      let n = case Map.lookup "count" m of
                Just (VI i) -> i + 1
                _ -> 1
      in (Map.insert "count" (VI n) m, VI n)

advance :: ValueMap -> Arc -> (ValueMap, [Int])
advance m a =
  let events = sortOn (start . part) (query counter (State a m))
      (next, resolved) = resolveState m events
  in (next, [i | e <- resolved, eventHasOnset e, Just (VI i) <- [Map.lookup "step" (value e)]])

main :: IO ()
main = do
  let a = captured 5
      b = captured 7
      prefix = samples a (Arc 0 80)
      after p = samples p (Arc 80 81)
  check "240 matching events precede a five-hit versus seven-hit cycle"
    (length prefix == 240 && prefix == samples b (Arc 0 80) &&
     length (after a) == 5 && length (after b) == 7)

  let cycles = intervals 1
      slices = intervals 40
      regular = s "x*3"
      beats = onsets regular cycles
  check "a regular pattern preserves all 480 onset times across partitions"
    (length beats == 480 && beats == onsets regular slices)
  check "an arc-dependent pattern gives 320 versus 640 onsets"
    (length (onsets adaptive cycles) == 320 && length (onsets adaptive slices) == 640)
  let original = onsets (s "x") cycles
      shifted = onsets (rotR (1/8) (s "x")) cycles
  check "a phase shift preserves counts but changes absolute times"
    (original == [0..159] && shifted == map (+ 1/8) original)

  let carry = concat . snd . mapAccumL advance Map.empty
      reset = concatMap (snd . advance Map.empty) cycles
      expected = [1..320]
  check "carrying state preserves the same 320 increments across partitions"
    (carry cycles == expected && carry slices == expected)
  check "resetting state each cycle changes 318 of 320 values"
    (length reset == 320 && length (filter id (zipWith (/=) reset expected)) == 318)
