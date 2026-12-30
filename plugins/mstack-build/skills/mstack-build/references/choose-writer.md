# Writer discovery and selection

Read this for steps 4 and 5 of section 0 after the leader model step. Return to step 6 once the writer is settled. When nobody can answer, apply `references/unattended.md` to every question here.

4. **Discovery message to `mstack-vendors`.** Skip ONLY when the prompt or row 5 already settled this session's own writer label (`claude` / `codex` / `antigravity`). Otherwise send this exact literal message (omit `Leader model:` outside Antigravity or when unknown):

   ```text
   Called by: mstack-build
   Host: <host table Host:>
   Workspace: <main checkout path>
   Leader model: <exact listed id; Antigravity only, omit if none>

   Job: developer
   Models: claude=<standard full headless id> <effort>; codex=<standard model> <effort>; antigravity=<standard model> <effort>
   ```

   Omit this host's own vendor from `Models:` when preferred (never pass `antigravity` on host `antigravity`). Resolve internally (no raw blocks; emit required notices/warnings). Build the three choices:
   - **This host's writer label:** always **available**, labeled `"this session writes"` (even on `Recommend: no developer here`; in Antigravity, whatever model it runs).
   - **External vendor with a `developer` row:** its `State` and `Reason`; when unavailable (not installed or signed out), include its fix command and name `mstack-setup`.
   - **Omitted as leader's provider** (Antigravity on Claude model -> `claude`): **unavailable** with the block's leader-warning reason.

5. **Resolve who writes (or ask).** Apply the first rule that matches:
   - Two+ writers named in the prompt -> ask the writer question without guessing. Different writers named per issue/task -> state one writer serves the whole run and ask.
   - One writer named in the prompt -> if available, use it (overriding recorded writer); if unavailable, show reason/fix (`mstack-setup`), install nothing, ask the writer question, never start with another writer unasked.
   - Plan-folder table result: `recorded writer <v>` -> use `<v>` if available, else show reason/fix and ask; `inferred way session writes` -> this host's label; `inferred way vendor writes` -> the single available external vendor, or ask when 0 or 2 are available; `ask (<reason>)` -> state reason (row 7: run from `<host>`) and ask.
   - **Writer question:** Ask once with your question tool — **"Who writes the code?"** — listing `claude`, `codex` and `antigravity` with each state/reason/fix (`"this session writes"` on this host's label; name `mstack-setup` on unavailable install/sign-in rows), and wait. Install nothing. On an unavailable answer, repeat its reason, ask again, and start no work.
