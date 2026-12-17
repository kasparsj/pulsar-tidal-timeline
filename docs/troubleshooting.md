# Recovery

Open **Packages → Tidal Timeline → Diagnostics**. Build versions describe verified artifacts. Check the configured boot, interpreter PID, last transport and track ages, row count and last observed error. A prior error can remain after recovery.

| What you see | Next step |
|---|---|
| Offline or connecting | Check the generated launcher and boot pair. Open a fresh window after selecting the pair. Boot once from a `.tidal` editor. |
| Launch not verified | Close the interpreter. Check the default interpreter, exact versions, path and build integrity. A persistent shell wrapper, Stack or Nix is unsupported. |
| No verified tracks | Evaluate `t1 "<bd!8>"`. After ordinary replacement re-evaluate each desired helper. Empty is not evidence of silence. |
| Expired or unavailable | Wait for fresh samples. Tracks expire after 1 s; transport after 3 s clears both. Reconnection can take additional publications. Inspect the editor console if it persists. |
| Ownership conflict | Close competing launches and start a fresh interpreter. Reloading the panel cannot resolve the same blocked child. |
| Setup error or missing objects | Check GHCi and the package environment. A damaged helper can leave ordinary Tidal available without rows. Close the session, remove the selection, run setup again and select the new pair. |

If the executable, compiler environment or boot itself is missing, restore the previous working paths before booting. Never reload helpers, switch interpreter mode or repair objects inside a running session.

## Removal

For a profile switch use **Restore Boot** with all disposable interpreters closed. It keeps the builds. If a setting write fails, check both paths and retry before any new launch; a second failure during rollback can require manual restoration from `selection.json`. If setup fails, correct package settings and rerun **Setup Boot**. Changing a field or preparing Silent alone does not switch off an already selected musical boot.

Missing sound cannot be diagnosed from Timeline. Verify the [destination and routing](musical-boot.md) only during an approved listening test. A missing or empty address is invalid input; an absent UDP receiver may produce no error at all. A helper or publisher fault can leave ordinary patterns playing. Use `hush` and verify the output independently.

Close **all** disposable interpreters and choose **Remove Setup**. It restores the recorded paths if still selected and removes matching owned files. Changed settings are not overwritten. If removal reports a mismatch, compare the saved `selection.json` with the current settings and restore the selected pair or original settings before retrying. Missing records, unsafe entries and live owner markers can prevent removal. A retained PID can conservatively block removal after PID reuse.

Open a fresh window to use the restored configuration. Disable/remove the package copy from the disposable profile. Modified files, unrecognized entries, and private launch directories can remain; no recursive session deletion is attempted. Discard the complete test profile only when it is known to be disposable. Do not share private session files.
