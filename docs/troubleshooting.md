# Recovery

Open **Packages → Tidal Timeline → Diagnostics**. Check Auto-Start, runtime verification, configured boot, interpreter PID, transport and track ages, row count and last observed error.

| What you see | Next step |
|---|---|
| Offline | Enable Auto-Start and boot Tidal in the ordinary supported GHCi. |
| Connecting | Wait for the attachment and fresh samples. Check the Tidal console and Diagnostics if it persists. |
| Attachment not verified | Check tidalcycles default interpreter, exact versions, language context and boot errors. Confirm that the boot defines a usable `tidal`. Existing `t1`–`t16`, witness or lifecycle bindings block attachment. After correcting the cause, boot a fresh GHCi. |
| No verified tracks | Evaluate `t1 $ s "bd*2"`. Ordinary edits and unknown transforms clear rows. Re-evaluate desired helpers when stock identity is restored. Empty rows do not establish silence. |
| Stopped | Evaluate `timelineRestart` in the same GHCi. |
| Expired or unavailable | Wait for fresh samples. Tracks expire after 1 s and transport after 3 s clears both. Inspect the console if this persists. |
| Ownership conflict | Boot a fresh interpreter to establish new ownership. |
| Clock stream unverified | If Clock started first, stop and start Clock explicitly in the attached GHCi. Timeline keeps its native transport until there is exact matching proof. |

Disable Auto-Start to prevent attachment to new sessions. It does not stop the current publisher. Evaluate `timelineStop` to stop that publisher without changing playback. Re-enabling the setting will not create another publisher in the same GHCi.

If the boot itself failed, check the user's ordinary boot and environment. Timeline only verifies the capabilities it needs to attach and cannot reconstruct every historical helper error. Do not reload modules or change package flags in a running session.

Missing sound cannot be diagnosed from Timeline. Verify destination, routing and actual output independently. A publisher fault can leave ordinary patterns playing. Use your boot's hush or independent output controls.

## Removal

Evaluate `timelineStop` in the disposable session if needed, disable Auto-Start, then quit that test interpreter. Remove the disposable package copy only after closing the test window. Existing older installed builds, saved selection files, user boot scripts, preferences and compositions remain untouched. If you have existing managed interpreter or boot paths from an older release, preserve the old records and review the configured paths before launching an ordinary boot. Discard a complete test profile only when it is known to be disposable.
