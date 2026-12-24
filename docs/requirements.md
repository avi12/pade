# ADE - Software Requirements (MVP)

Status legend: ✅ done · 🚧 in progress · ⏳ planned (MVP) · 🔭 later

## 0. Product thesis

ADE wraps an agent CLI running **unmodified** in an integrated terminal and builds
a comprehension-first GUI around it. It uses the user's existing subscription (no
token metering) and stays ToS-clean by only reading the PTY stream and typing into
it. Core mission: cure "code-blindness" - the user stays the owner while the agent
writes.

## 1. Functional requirements

### 1.1 Terminal (✅)

- R1.1.1 Run an agent CLI in a real PTY (Windows ConPTY via `portable-pty`).
- R1.1.2 Render terminals through xterm's DOM renderer so no terminal owns a
  dedicated WebGL context or VRAM; hidden tabs and unfocused windows also pause
  cursor blinking while continuing to consume PTY output. Covered and minimized
  windows retain WebView2's native occlusion throttling so Chromium may suspend
  their visual work entirely. On Windows, PADE's own window runs at normal
  priority so typing stays responsive, while the PTY host (and so every agent
  and tool it starts) and the task runner's commands use the below-normal
  priority so foreground applications win CPU contention.
  While the user reads scrollback, live output remains ordered and complete but
  paints at a bounded cadence; during an active wheel gesture, painting waits
  until 120ms of quiet (at most one second) so incoming tokens do not block it.
- R1.1.3 Bi-directional: stream output in, send keystrokes/resize out.
- R1.1.4 Command configurable via `ADE_AGENT_CMD` (default: platform shell).
- R1.1.5 ✅ **Split panes** - show multiple agent sessions side by side (add an
  existing session or launch a new instance into the split; remove a pane). All
  sessions stay mounted so scrollback survives; the grid refits on layout change.
- R1.1.6 ✅ Per-tab **status dot** - starting / working (pulses) / ready (halo) /
  exited, shared from each terminal's idle detection via a `lib/stores` store.
- R1.1.7 ✅ **Session persistence across an accidental reload or a webview
  crash** - the window persists its pane mapping (localStorage, keyed by window
  label) and boot re-attaches whatever the backend still hosts (`pty_list` ∩
  snapshot), replaying `pty_history` per pane; the `w=` window query is kept
  rewritten to the project actually on screen so a reload never routes off a
  stale spawn intent. The key survives the _rebuilt_ webview a crash recovery
  hands the window, which sessionStorage did not - that gap orphaned live PTYs
  behind a freshly spawned agent. Never across a _deliberate_ app exit: the app
  ends every PTY as it exits, so the intersection is empty and the snapshot
  cleared.
- R1.1.7a ✅ **Agents survive an app that is killed** - a dev rebuild
  (`tauri dev` restarting `pade.exe`) or a crash. The PTYs live in a separate
  PTY host process (the same executable in `--pty-host` mode, run from a
  build-named copy, started outside cargo's job and the app's process tree),
  one per app instance; the restarted app reconnects, rebuilds every window
  other than `main` that still owns sessions under its old label, and each
  window re-attaches through R1.1.7. The host ends itself after 60 s with no
  sessions and no app, and a crashed host takes its agents with it (a
  kill-on-close job), so no agent is ever left running unreachable. A host from
  an older build keeps serving its sessions; an idle one, or one speaking
  another protocol version, is replaced.
- R1.1.8 ✅ **Intent-based leave** - a deliberate leave (back to the picker,
  closing the window) kills the window's agents - of every project it holds -
  _gracefully_: it
  waits per session for the idle prompt (`sessionStatus === ready`, the
  output-quiet signal - never child-process counting, which mis-reads persistent
  MCP servers), capped at 30s, so nothing mid-flight is severed; the agent's
  auto-save + `/resume` cover continuity. The window close is intercepted
  (`onCloseRequested`) so the X waits the same way before the window is
  destroyed, and the backend ends whatever PTYs a closed window still owned, so
  no agent outlives its window. An accidental reload records no leave and
  re-attaches instead. Opening another project is not a leave: nothing stops.
- R1.1.9 ✅ Agent UI themes match PADE from the first process in a new project.
  Each agent registry entry owns its verified safe channel: launch arguments,
  environment, a PADE-owned TUI config, native system following, or terminal
  palette inheritance. Before Claude's first process starts, PADE creates its
  registered `.claude/settings.local.json` seed with `theme:auto`, then supplies
  the resolved terminal scheme. The generic seed path is extensible to future
  agents and never overwrites existing project settings.
- R1.1.10 ✅ Closing a visible session tab uses the same collapse animation from
  its close button, middle-click, Ctrl+W, or Ctrl+F4. Reduced-motion mode still
  removes it immediately.
- R1.1.11 ✅ **Find in the terminal** - Ctrl+F opens a find bar over the focused
  pane instead of sending a raw ^F to the agent: incremental search as you type,
  every match washed and the active one lit, a "3 of 12" readout, Enter /
  Shift+Enter to step, Escape to close and hand the keyboard back. Three toggles
  decide how the term is matched - **match case** (Alt+C), **whole word**
  (Alt+W) and **regular expression** (Alt+R) - and each pane keeps its own, so a
  refined search survives closing the bar. A pattern that is still half-typed
  reads as "Bad pattern" rather than a search that found nothing. It searches
  the terminal's own buffer - a shell's full scrollback, and the visible frame
  while a fullscreen agent holds the alternate screen (that agent's transcript
  lives in its process, not in the terminal document).

- R1.1.12 ✅ **A workspace can be more than one repo.** PADE discovers what a
  workspace is made of - every nested checkout (its own `.git`: a multi-repo
  folder, a submodule, a worktree) and every declared package (a monorepo's
  members) - as one list. When there is more than one, the top bar grows a member
  switcher: each entry shows its branch when it is a checkout, and the one you
  pick is what the branch pill reports and where a new agent tab, a worktree
  launch and the editor open. The Change Feed labels each group with the branch
  of the checkout its files are actually in. A single-repo workspace is unchanged
  - no switcher, one branch pill, exactly as before.

### 1.2 Change Feed (✅ core, 🚧 depth)

- R1.2.1 Filesystem watcher emits an event per save (`notify`).
- R1.2.2 Each event → a card: filename, path, kind, ± line delta, plain summary.
- R1.2.3 Ignore VCS/build noise (`.git`, `node_modules`, `target`, `dist`, …).
- R1.2.4 ✅ Click a card to expand its real per-file diff (via the git seam) with a
  **Unified / Split** toggle and open-in-editor; cached per path. 🔭 agent intent.
- R1.2.5 ✅ The watcher follows the window's sessions: every project the window
  holds a session of is watched (`watch_projects` with their explicit roots -
  never the process's cwd, which can drift from them), each into its own feed, and
  the feed shows the current session's project. Switching sessions shows that
  project's changes, including ones made while it was in the background.
- R1.2.6 ✅ Every diff surface (feed card, Git panel, commit modal) prints each
  code line **in full**: long lines wrap (`DiffView.svelte`), never clip or hide
  behind a horizontal scroll; the diff stays hunks + context, never the whole file.
- R1.2.7 ✅ **Exclude what the project ignores.** In a git project, "ignored"
  means exactly what git ignores, and nothing else. The watcher applies an ignore
  policy fixed per project watch: in a git work tree it defers to git itself (`git check-ignore` -
  nested `.gitignore`, `.git/info/exclude`, global excludes, negations), and with
  no git it falls back to **technology-common ignore directories inferred from the
  root manifests** (`package.json`→`node_modules`…, `Cargo.toml`→`target`, Python /
  Go / JVM / Ruby / PHP / .NET, …) plus every `.gitignore` from the root down,
  nested ones overriding those above. Like VS Code, git is asked in one batch per unknown
  path (the path and the folders above it), the answers are memoized and reset
  when a `.gitignore` changes, and nothing under a folder known to be ignored
  asks git again. An ignored change still reaches the feed, marked
  ignored, and the toolbar's **Hide ignored** switch (on by default, a setting
  of its own) hides it. The switch shows in every git project, and elsewhere only
  while the root has a `.gitignore`; creating, editing or deleting one re-marks
  every change the feed holds, so a path the project starts ignoring hides and one
  it stops ignoring comes back. A noisy folder (`node_modules`, `target`, `build`,
  …) is dropped outright only where the project ignores it, so a tracked `build/`
  file is a change like any other; `.git` is always dropped. An already-ignored
  file never flashes into the feed: when git can't answer for a moment (an agent
  busy in the repo), the `.gitignore` files decide and that non-answer isn't
  remembered. The feed keeps the newest 300 shown and 300 ignored changes
  apart, so ignored churn (a browser profile, a build cache) never pushes the
  shown changes out. A path gone from disk is asked about as a file and as a
  folder, so a deleted lock folder only a folder pattern (`.build-lock/`)
  ignores is ignored; a file's newest change carries its mark to the file's
  earlier changes; and `sed -i`'s scratch file (`sed` + six characters) is
  scratch, like an editor's.
- R1.2.8 ✅ **Language logos on cards.** Each change card leads with the file's
  **brand logo** (a local `.svg` under `src/lib/icons/` - `languages/`, `formats/` and kin - rendered via `Icon.svelte`)
  instead of a text chip - multi-colour marks (TS/JS/Python…) keep their brand
  fills, single-colour marks and format glyphs take the card's language tone. An
  unrecognised type falls back to the text badge, so every row stays tagged.
- R1.2.9 ✅ **The feed survives panel switches.** Events accumulate in a persistent
  store (`lib/stores/workspace/change-feed/feed`) that owns the single live subscription, so switching the
  side panel away from the feed and back no longer empties it (the panel unmounts on
  every switch; the backend keeps no replay). Cleared on a workspace switch.
- R1.2.10 ✅ Git state follows repository lifecycle changes. Creating or removing
  the workspace's `.git` entry re-arms the non-recursive state watcher and emits
  fresh Git/ignore state without polling.
- R1.2.11 ✅ A tracked file whose first observed event is deletion still previews
  as a full removal. Since `notify` arrives after the file is gone, this one case
  reads a bounded `HEAD` snapshot; normal first-touch previews remain live and
  Git-independent.

### 1.3 Highlight → Agent bridge (✅)

- R1.3.1 Selecting text in a side panel offers "Send to agent".
- R1.3.2 The selection is injected into the terminal's input.
- R1.3.3 ✅ Programmatic clipboard, selection, and runner-output sends use
  bracketed-paste framing without Enter, so embedded newlines cannot submit shell
  commands. Only explicit prompt-delivery flows append a separate Enter.
- R1.3.4 ✅ **Files into the composer** - Ctrl+V with an image on the clipboard
  pastes the saved PNG's path, and files dragged from Explorer or an IDE onto a
  terminal pane paste their paths (quoted when they hold a space, space
  separated). The target pane is outlined while a file hovers over it, so a
  split shows which agent will receive the drop.

### 1.4 Version-control review panel (✅ core, 🚧 verbs)

- R1.4.1 Behind a git seam (MVP: `git` CLI; `git2`/`gix`/jj later 🔭).
- R1.4.2 ✅ Working-tree status grouped: unstaged = "unreviewed", staged separate.
- R1.4.3 ✅ Recent commits (log) with author, message, relative time.
- R1.4.3d ✅ **The panel's refresh pulls** - with a remote it fast-forwards the
  repo from it first (`git pull --ff-only`, the same pull as the feed's Sync
  all, refused with uncommitted changes), says how that went in a toast, then
  reads status and log again; without one it only reads them again. Its icon
  spins until that is done, and commits that just arrived pop into the log
  with a brief accent wash (the first read of a repository shows its log as
  it is).
- R1.4.3a ✅ Ctrl/Cmd-clicking the top-left project button opens the repository
  root in the system browser, while a plain click still opens its window menu.
  A missing remote or opener failure is surfaced instead of silently doing
  nothing.
- R1.4.3b ✅ Ctrl/Cmd-clicking the branch pill follows that branch on its remote.
  Provider routes are registry-driven (GitHub, GitLab, Bitbucket, Codeberg/Gitea,
  Azure DevOps), with unknown hosts falling back safely to the repository root.
  The remote's default branch also opens the repository root rather than a
  redundant branch-tree page.
- R1.4.3c ✅ **Switch branch from the branch pill** - it drops the repo's local
  branches (current one marked) plus the branches only a remote has yet, which
  check out as a local tracking branch on the way in, so a fresh clone can reach
  work it never checked out. Git's own refusal - uncommitted changes in the way,
  a branch already held by another worktree - is what the toast says. The pill,
  the member chips and the feed follow HEAD wherever it moved (`git://state`).
  Working a branch _beside_ the current one, rather than in place, stays the new-
  agent menu's worktree launch.
- R1.4.4 ✅ Per-file colorized diff view (shared parser `lib/code/diff.ts`; wash tokens).
- R1.4.5 ⏳ Review verbs on agent commits: approve / send-back / explain.
- R1.4.6 ⏳ Manual commit path (agent-oriented by default, not exclusive).
- R1.4.7 ✅ **Restore a version** - a plain-language description ranks prior commits
  (fuzzy token overlap + time hints) and checks the chosen one out **non-
  destructively** on a `pade/restore-<sha>` branch (never a hard reset; dirty-tree
  errors surface). 🔭 `git bisect` oracle plugs into the same `run_git` seam.

### 1.5 Agent tree (⏳)

- R1.5.1 Show the live spawn hierarchy: root session + subagents/background tasks.
- R1.5.2 Per-node status (running/waiting/done/merged/error); blocked nodes surface.
- R1.5.3 🔭 Interrupt/redirect individual nodes.

### 1.6 Usage meter (✅ meter, 🔭 burn-rate)

- R1.6.1 ✅ Adapt to the running agents - the top-bar meter groups quota **per
  running agent**; agents without a reliable source show an honest "unknown".
- R1.6.2 ✅ Show % used and reset time. For Claude: the live 5-hour + weekly
  windows from the vendor's OAuth usage endpoint (the local token, cached, no
  message quota spent), with the subscription-tier label as offline fallback.
  At a window's advertised reset boundary its expired percentage and severity
  clear immediately, and the meter bypasses its normal cache once to fetch the
  new window instead of displaying stale usage until the next poll.
  🔭 burn-rate warning.
- R1.6.3 ✅ Claude's **extra usage** row (the monthly spend cap on usage credits)
  shows the prepaid **credits balance** left - only while extra usage is on; the
  balance is read from the organization's `prepaid/credits` endpoint in that case
  alone, so an account with extra usage off never shows (or fetches) one.

### 1.6a Auto-handoff (✅)

- R1.6a.1 ✅ Track each session's **context-window** fill - parse the agent CLI's
  own indicator from the PTY stream (`lib/stores/agent/context.svelte.ts`), with a
  conservative byte-estimate fallback.
- R1.6a.2 ✅ Near the limit (≥90%), while the agent is idle and quota allows
  (usage gate), **hand off automatically**: ask it to write `continue-<slug>.md`,
  wait for the watcher to see it, end the session, and launch a successor seeded
  to resume from that doc. Opt-out via `prefs.autoHandoff` (default on).
  The successor is the **same agent** while it has usage headroom, and only
  crosses over to another installed agent when it doesn't. Headroom means its
  headline quota is **not fully spent** (96% used is quota left, not quota gone)
  **or usage credits can carry it past that cap** - only an agent that truly
  cannot work hands its session to a different one.
  🔭 the CLI context parser is heuristic and should be tuned to the real output.
- R1.6a.2c ✅ **A `/goal` survives the handoff.** A Claude goal keeps the agent
  from ever settling, so a session whose footer shows "◎ /goal active" hands off
  mid-turn once over the threshold: PADE reads the goal's condition from the
  session log, stops the turn (Esc), types `/goal clear`, gets the doc written
  and, once the successor has read it and settled, types `/goal <condition>`
  into the successor. A handoff that stops short gives the goal back to the
  session (`lib/stores/agent/handoff/handoff-goal.ts`).
- R1.6a.2d ✅ **Only a fresh reading ends a session.** The fill a handoff acts on
  comes from the session log (tokens over the model's window; a failed catalog
  fetch keeps the last known window) and, without it, from an on-screen
  percentage only while it was seen in the last 10 seconds - a stray "70% …
  context" in output long gone once handed off a 47%-full session. The log is
  read again whenever the session goes quiet and every minute while it works,
  since a `/goal` keeps one turn running for hours.
- R1.6a.2e ✅ **A handoff note shows only in its own project.** It appears
  while the session's project is in front and hides over any other, so
  another project's handoff never reads as the front session's - and, shown
  only there, it needs no project name ("Claude Code context at 61% …").
- R1.6a.2b ✅ **PADE never types over the user's prompt.** Every request PADE
  types into an agent (the handoff doc request, pacing's "continue") waits until
  the user has stopped typing for 5 seconds and has no unsent draft in the
  composer - estimated from the keystrokes the pane sent (typing and pastes add,
  Backspace takes away, Enter, Ctrl+C, Ctrl+U and a double Esc empty it). A draft
  untouched for 5 minutes no longer holds it back, since the estimate may have
  missed how it was cleared (`lib/stores/session/composerDrafts.svelte.ts`).
- R1.6a.2a ✅ **A handoff never severs background work.** Idle means the agent
  itself reports nothing in flight - no turn, background agent or dynamic
  workflow - read from its terminal title (`lib/stores/agent/agentActivity.svelte.ts`;
  Claude Code's `◐`/`◑` busy glyph vs its `✳` idle glyph), not just quiet output:
  an unfocused Claude Code stops ticking its spinner, so a session waiting on a
  workflow looks idle. Every handoff path - the threshold scan, the usage-recovery
  `force`, and the MCP-change restart - waits for that report to clear, however
  long, both before asking for the doc and before ending the session, and shows
  a status note while it waits. An agent that announces no such glyph falls back
  to the output-quiet gate alone.
- R1.6a.3 ✅ **Consumed docs are retired - and only consumed ones** - when the
  successor's own activity report shows its first turn ran and finished (it has
  certainly read the doc by then), the app deletes the `continue-*.md` via the
  narrow `handoff_doc_delete` seam (bare handoff-doc names only), so completed
  handoffs never litter the project. Nothing else retires a doc: a successor that
  reports no turn - an agent that announces no activity, one that fell over on
  boot (a CLI rejecting the model its account is configured for), a session that
  disappears, a first turn still running at the deadline - keeps its doc, because
  a handoff deleted unread costs the whole session's work.
- R1.6a.4 ✅ **Usage-limit auto-resume** (`lib/stores/usage/usageResume.svelte.ts`) -
  the sniffer spots the CLI's usage-limit stop in the PTY stream and the rendered
  screen ("You've hit your session limit · resets 5:30pm", "limit reached", a
  spend-capped stop, the rate_limit/429 failure - never the softer "approaching"
  warning), confirms it against the agent's own account usage (a healthy window
  means stale scrollback), then **waits - it never nudges a limited session**.
  While waiting it re-reads the account every minute (the backend caches the
  endpoint ~3 min) and continues the session **once**, the moment it can run
  again: the window resets (the API's to-the-second `resets_at`; the message's
  own clock only when the account is unreadable), or **usage credits are turned
  on server-side** (`extra_usage` → `CreditsState.available`), which the CLI
  itself never notices. If the agent's screen already shows a turn running ("esc
  to interrupt" - its own auto-continue or the user got there first) nothing is
  typed. Otherwise **"continue"** goes into the same session while its context
  has room, the **auto-handoff flow** takes over when it doesn't. The API-error
  auto-retry never claims a usage-limit stop, even one worded as an API error.
  Opt-out via `prefs.autoResume` (default on).
- R1.6a.5 ✅ **Usage pacing** (`lib/stores/usage/usagePacing.svelte.ts`) - an
  account spending faster than what is left of a usage window lasts is slowed
  steadily, a little at a time, so it never sits locked out for hours at the end
  of the window and never needs long breaks to catch up. Getting work done
  matters more than going without a break: a window whose pace would spend it
  only a short break before its reset (against the week's target) slows no one.
  While you aren't idle no break pacing gives, a rest or that wait, runs past
  30 minutes; once you're away a rest may run to 2 hours, and it is cut short
  when you return. Only a spent window waits longer, for its reset. While
  you're away the rate of work doesn't matter, only that it gets done: a window
  is left unslowed until it reaches what an even spend allows by the time you're
  expected back (all of it when it resets before then), so you return to room
  for work you didn't foresee. There is no usage level
  below which pacing looks away. Each paced window (the 5-hour **session** and
  the **weekly** one) answers one question, from the first percent on: what
  share of its current spend can the account keep
  (`lib/usage/pacing/engine/rate/usage-pace.ts`)? The **affordable pace** is what is
  left over the time left until the reset - of the whole session window, but
  of the weekly one only up to the user's **weekly usage target**, keeping the
  rest as headroom (its even spend climbs to the target by the reset). The
  target is a slider and number box in the usage panel, 5% to 95%, 90% unless
  chosen, so headroom is never chosen under 5%. A running week that has already
  passed a newly chosen target may use up to 95% instead, and the target starts
  at that limit's next reset; one already past 95% rations what is left evenly
  to its reset, with no burst allowance. An effort or
  model step is taken only when it alone saves the share the account must
  shed; a deeper shed goes straight to rests, since a notch at a time leaves
  the account over pace for the hours its pace takes to be measured again.
  On top of it sits a **burst
  allowance** of 10% of the window: the room left between what is used and an
  even spend so far, within 0 to 10%. Nights and breaks refill it, and every
  rise in usage - from any session on the account - drains it, paid out over 8
  hours of a week (a quarter of an hour of a session window). The **keep share**
  is (affordable pace + allowance / payout time) / the account's pace. One
  session's half-day burst fits in the allowance and slows nothing; several
  sessions bursting at once drain it within hours and the keep share slides
  toward what lasts. The account's pace is its measured burn while its agents
  work (its usage deltas over the last 3 hours of working time, from the
  readings each minute; the readings move in whole percents, so it is measured
  tick to tick, and a flat stretch under 2 hours counts as not yet measured
  rather than as no burn, since one percent can take over an hour to cross),
  raised to what its sessions run now when that is more: the burn per
  unit of load is calibrated as it is measured, so a session starting on, or
  switching to, a dear model such as Fable counts the moment it does, not ten
  minutes of readings later. Under a keep share of 0.95 the window is over pace.
  Usage credits don't turn pacing off - going over costs real money.
  An account's burn is shared by every session on it and their subagents, and
  the slowdown is spread as an **equal share each**
  (`lib/usage/pacing/engine/round/water-level.ts`). A session's load is its own plus
  all its subagents'. The account may spend keep share × the sum of the loads,
  and every session may spend up to the same level: the one at which the loads,
  each capped at it, add up to that (loads 60, 30 and 10 with 60 to spend give a
  level of 25: 25, 25 and 10). A session at or under the level is left alone -
  no step, rest, subagent hold or spawn block. One above it is slowed by its own
  keep share, level / load: which effort or model step covers it, its rest
  rhythm, its subagents' holds and whether it may spawn. A session with many
  subagents splits its one share among itself and them, and everyone keeps
  working: no session rests in another's place. Load means **demand**, what a
  session spends while unthrottled (`session-control/demand.ts`): a measured
  burn is scaled up to the time the session was not resting, a held subagent's
  by what its hold saves, and a resting session counts with the demand it had.
  With the shed unknown only the largest load is nudged. A stepped-down
  session's new subagents spawn on its paced model (the spawn cap below). A
  Claude session's share is **measured** from its own transcripts (the tokens it and its
  subagents spent in the last 20 minutes, priced by list-price ratio,
  `lib/usage/pacing/engine/steps/token-price.ts`), any other agent's is estimated from its
  model, effort, time spent working and subagents.
  **One decision per account, across every window**: every live session in
  every PADE window counts, the background ones and other projects' alike.
  Each window reports its working and resting sessions each scan; one window
  (the first label among those reporting) plans the account's round over all of
  them and every window takes the steps that fall to its own sessions
  (`lib/stores/usage/usageAccountRound.svelte.ts`).
  **Running subagents are reached inside the turn**: each one's spend is measured
  from its own transcript (written in the last 3 minutes = running). While its
  session is slowed by an effort or model step, each is **held N seconds before
  each of its tool calls** (N sized to the session's shed and following it, up
  to 45 s), then, still over at the longest hold, told to **wrap up** - its next
  tool call is refused with "finish now with what you have and report back". A
  session slowed by rests holds no subagent besides: the rest holds them all. A
  session shedding 30% or more starts **no new subagents** (the spawn is refused
  with a reason the parent can act on: the account is spending faster than its
  budget, the limit is not close, so it carries on itself without subagents
  rather than stop and wait). As room comes back on every
  session of the account, each hold halves until it lifts
  (`lib/usage/pacing/engine/steps/subagent-steps.ts`, `account-round.ts`). A session pacing
  is **stopping** (stop or rest, until it has stopped) has every tool call -
  its own and every subagent's - refused except the ones that stop work, so the
  stop lands mid-turn. A **rest or stop** pauses, never kills, for an agent
  whose hook can hold (Claude), however long it lasts: the hook **holds** every
  tool call - the session's and each subagent's - until the pause ends or is
  lifted, then lets it run as asked. One call is held at most 55 minutes; a
  longer pause lets that call through and holds the next. No key is pressed, no
  subagent is killed, no "continue" is typed afterwards, and a session that is
  quiet for minutes in a long command is left alone
  (`lib/usage/pacing/session-control/pause/rest-hold.ts`). The main agent's running turn is also interrupted (the
  interrupt key only), so its screen doesn't show work, and
  it gets a short carry-on when the pause ends; subagents running inside that
  turn are left to wait instead. Where the hook can't hold (an
  agent without one, or a pause it couldn't be told of), a running session's
  turn is interrupted with Esc as below, and an idle one is left as it is.
  What pacing tells an agent is kept to a sentence or two. All of it reaches the agent through one pacing control
  file per session, read by the agent's `PreToolUse` hook on every tool call
  (`agents/running_model/pacing_control.rs`; with no file the hook exits at
  once, about 17 ms). Claude gets all of it (hook input names the subagent in
  `agent_id`, Claude Code 2.1.69 and later); OpenCode gets the stop and the
  spawn block through its plugin; Codex and Copilot sessions are paced whole,
  between turns. A session keeps the hooks it launched with, so every hook
  runs a **stable hook sink** the app refreshes to its current build at start
  (`agents/running_model/hook_sink.rs`): a session launched once runs the
  newest sink logic for life, whichever PTY host launched it. A running
  session with no holding hook has its **turn interrupted through its
  terminal** (`lib/stores/usage/pacingInterrupt.svelte.ts`): the interrupt key
  alone, from one table (`lib/agent/interrupt-keys.ts`): Claude Esc (or the
  user's own chord from `~/.claude/keybindings.json`, read and never written),
  OpenCode Esc twice, and Esc for Codex, Copilot and any other terminal agent.
  Only when subagents still run 15 seconds later (its transcripts, or the
  screen's background-agent count) is one brief line typed, asking it to stop
  them and start nothing new until the pause ends; a session with none is
  typed nothing, and an idle one is not touched. The short carry-on at the end
  names the subagents that were ended. The usage panel's pacing card lists each
  paced subagent with its step (held Ns, wrapping up, spawns blocked).
  **Per usage account**: windows, measured pace, presence readings and
  shares are kept per billing account, so agents sharing one share them and
  others are untouched; presence and habits are machine-wide. An agent that
  reports no 5-hour or weekly usage (Copilot reports a monthly quota) is left
  unpaced, and the card says so.
  **Sessions you continued** (Continue anyway, a prompt typed into a paced
  session, Skip this window) are never interrupted for that run; what they
  spend comes off the account's budget first and only the remainder is shared
  by the others, who rest longer - fully when nothing remains - headroom
  included whenever the measured pace does not fit. A continued run stays yours
  until it goes quiet, until Windows (when trusted) says you are away, or until
  the session has gone untouched longer than your own reply rhythm: the gap
  nine in ten of your recent replies beat, that session's own, else yours
  across sessions, newer ones weighing more, with no limit until ten gaps are
  known; gaps spanning sleep, a lock, inactivity or PADE being closed don't
  count. Typing in it again makes it yours again until pacing pauses it. Once
  the run ends it rejoins the others, and the overspend is paid back by the
  usual even spread. When the continued runs alone run past a limit before it
  resets, nothing overrides you: the card says which limit and roughly when.
  **Work more while I'm here** (off unless switched on in the card; named for
  idle time before, and whoever had it on keeps it on): work is done while you
  are at the computer and spaced out while you are not, never stopped, and the
  week's total and target stay put. One rule for every kind of absence - a
  meeting of any length, your usual hours, or simply being away now - in one
  planner with one input, whatever sources there are. A forecast lists the
  stretches you are expected away up to the weekly reset, each with how much it
  is believed: every calendar busy time (believed by the share of event time you
  were seen away, fully until observed), and outside calendar time each quarter
  hour of the week as far as it was seen away - `seen away / (observed + 1)`, so
  little data lends little and none changes nothing. A missing, disconnected or
  distrusted source adds nothing, and an empty forecast is plain even pacing
  through the same arithmetic.
  **What you are doing now** is evidence about the same forecast. Each source
  says here, away with a confidence, or nothing, asked in one order (below);
  the first with an opinion decides. Here: what is under way, an event
  included, is dropped and the pace is that of a present hour at the next scan.
  Away: the next quarter hour is believed away
  `time away / (time away + 15 minutes)` more - one quarter hour of it counting
  as one observation, by the rule the habit is believed by - so there is no step
  for a coffee break to trip: the pace eases a little each scan (by 2 minutes at
  most about a tenth, by 5 a quarter, by 15 a quarter to a half, the most while
  there is burst allowance to hold back) and a long absence reaches the full
  easing smoothly; nothing is guessed about when you will be back.
  Windows' own idle timeout already hides the shortest breaks.
  **The weighing.** An hour weighs `1 - belief / 2`. The weekly window spends
  what is left over the weighed time, so present time gets more (never more than
  twice its share) and absent time goes on steadily at no less than half the
  pace around it; the burst allowance never spends into the half of an even
  spread that absences still ahead keep. The weekly window's even spend, and so
  its allowance, follows the same weights; inside an absence the allowance (on
  the 5-hour window too) falls away as far as it is believed. Nothing is
  stored: a moved or cancelled event, a wrong habit or your return plans again
  from what was really spent, so lent time is paid back by the usual even
  spread, and a rest planned during an absence ends once none is foretold. The
  card says "Using more now: you're away tomorrow from HH:MM" ("you're usually
  away" when it is the hours), "Spreading work over your event until HH:MM", or
  "Spreading work while you're away".
  **The sources, in order.** (1) The checks Windows Update itself makes before
  it takes the PC to be free to restart, mirrored from its defer check as far
  as a normal user's process can: a locked PC is away whatever else holds;
  otherwise here when the whole PC's user presence
  (`GUID_GLOBAL_USER_PRESENCE`) is present, an app requires the display to stay
  on (`SystemExecutionState`, display bit), Windows' notification state is
  busy, full screen, presentation, app or quiet time, or the phone call or game
  state is up. The system-required bit (builds and PADE's own agents hold it),
  battery and AC power, and the servicing block request are about whether a
  restart is safe, not about a person, and are not read. PADE never asks for
  the display itself, and a full screen window of its own is not counted. The
  phone call and game states are undocumented (WNF): a failed read or an
  unexpected size counts for nothing and is logged once. The global presence is
  documented for services only, so it is believed only once it has reported
  something other than present. (2) Typing or clicking in PADE during an event.
  (3) This session's presence (`GUID_SESSION_USER_PRESENCE`). (4) The
  calendar. (5) The habit of the week. The first three read the moment, the
  last two foretell any time; within each kind a later source only stands in
  for a silent earlier one, and a moment away that the calendar or the habit
  also foretold away is believed more than either. A silent, failing or
  distrusted source says nothing, and with all of them silent pacing is plain
  even pacing. There is no idle threshold of PADE's, and how often you are
  there is
  learned per hour of the week (recent weeks weigh more), storing presence
  only, in `%LOCALAPPDATA%\pade\presence-hours.json`. While the signal can't
  be trusted (not registered, no value yet, a day of PADE running without one
  inactive period, or "inactive" while you type in PADE) neither it nor what it
  taught is used, nothing is learned and the card says why.
  **Google Calendar** (optional, under that switch; setup in
  `docs/google-calendar-setup.md`): the user's own Desktop OAuth client comes
  from the `PADE_GOOGLE_CLIENT_ID` and `PADE_GOOGLE_CLIENT_SECRET` keys of
  `%APPDATA%\pade\.env` (debug builds also take a repository-root `.env`, the
  former winning), read again whenever the card is shown or Connect pressed; the
  card offers Connect when both are set and otherwise names the missing ones.
  Connect signs in through the system browser (loopback redirect, PKCE, state, a
  five-minute cancellable wait), scope `calendar.freebusy` only. Only the refresh token is
  kept, sealed with DPAPI under
  `%LOCALAPPDATA%\pade\google-calendar\`; Disconnect revokes and deletes it,
  and nothing secret is logged. PADE reads only the primary calendar's busy
  times, from a day back (so an event under way keeps its start) to eight days
  ahead (past any weekly reset), kept in memory. It syncs on
  start and connect, every 5 minutes, when the PC wakes, when a busy time starts
  or ends, and on **Sync now**; every sync restarts the 5 minutes, one runs at a
  time, and the button is disabled meanwhile. The card says when it last synced.
  A busy time counts as **away** only as far as nothing says you are here: an
  event is not a sign you left the PC (an online meeting). Typing or clicking
  in PADE during it means here until Windows next reports inactive or locked,
  or the event ends. Times ahead are the calendar's and the habit's alone.
  Offline, refused or failed reads drop the busy times (as if not
  connected) and retry with backoff (1 minute doubling to 5); being rate
  limited (403 or 429) keeps them and holds every sync, the button included,
  for 5 minutes doubling to an hour; an expired
  or revoked grant waits for the user to connect again. The card says which.
  Not connected, nothing changes.
  Pacing has one goal - get as much done as possible without the weekly or the
  5-hour limit running out before it resets - and one setting: an **On / Off**
  switch (`prefs.usagePacing`, on unless turned off) in the **Usage pacing**
  card of the top-bar usage panel (`lib/usage/pacing/settings/`, shown even
  with no agent running). It is account-wide: no presets, no per-step
  choices, no per-project overrides. While a window keeps less than its
  spend, PADE climbs the same steps one at a time, mildest first, each session
  over the level by its own shed (1 − its keep share): **lower effort** (a level at a
  time, to the bottom of its ladder), **cheaper model**
  (`lib/model/model-cost.ts`, via the same switch a tab's model pick uses),
  **rests between work** (sized so work and rest average out to the keep
  share: a cycle of work then rest = work × (1 / keep − 1) does the same total
  work whatever its length, so the shortest waits come from the shortest
  useful work stretch, 5 minutes; a rest under 2 minutes is all interruption,
  so a high keep share lengthens the stretch instead; no rest runs past 2
  hours, so a slow keep share still works a stretch that measures the pace
  again; after a rest it works a full stretch before the next, so a "continue"
  is never cut off at once - the stretch counts from when the rest ended, idle
  time included, and a session that never rested may rest at once; the stretch
  is skipped when what is left can't hold one), and, only when not even the
  slowest rhythm fits - nothing is left, or not one 5-minute stretch of work and
  the reset is more than the longest rest away - never for a pace however far
  over - **stop until there's room**, after which the agent continues on its
  own. A stop taken while the window still has room goes back to work at the
  next scan.
  After a step the account's pace is measured again (10 minutes of work) before
  the next one. A pause interrupts running work (Esc) and, for an agent with a
  stop hook, refuses every further tool call; "continue" is typed only into
  work pacing stopped. A rest instead holds the tool calls until it ends, so nothing
  is interrupted and nothing is continued. A tab's SLOWED / PAUSED badge says, in its hint and its
  details, when the session is back to normal - each time in the details
  reads "at 2:49 PM" or, clicked, "in 6h 59m". A live line per limit shows the active agent's spend,
  when it resets, when it runs out at this pace (the weekly limit at its spend
  over the last day, nights included, so a burst early in the week that pacing
  has since slowed doesn't forecast a run-out it won't reach; its average since
  the week started until a day of readings, at least 6 hours, is behind it),
  and how many sessions pacing slows. A model step reaches the session's
  subagents too: a new one starts on the cheaper model, and one already
  running a dearer model - which can't change model mid-run - is stopped at
  its next tool call and asked to report what is left, so the main agent
  continues it in a new subagent on the cheaper model. Every step undoes itself as room comes back (a cheaper effort or
  model steps back up once every paced window keeps 1.3 times the account's
  spend, clear of what one step saves so it doesn't see-saw; a paused session
  goes on once its keep share is back to 1), and everything reverts as the window
  resets; a choice the user makes in between is theirs to keep.
  **Around a reset the pace decides, never a fixed number of minutes**
  (`lib/usage/pacing/engine/rate/week-reset.ts`). What is left of a window is read
  allowing half a percent, since readings are whole percents. When the measured
  pace, held to the reset, fits in it, a window paces no one: nothing is
  stopped, rested, stepped, held or kept from spawning, and a session it paused
  goes on at once. For the weekly window this holds only close to the reset, once
  time left × pace is no more than the target's headroom; further out the target
  paces it as usual. Once the reset is nearer
  than the pace would take to spend the target's headroom, the headroom is
  released and the window is paced to land on its limit at the reset, with no
  burst allowance. The 5-hour window has no headroom, so only the fit applies;
  in the last quarter of an hour it, too, never allows more than lands on the
  limit. While the pace is unmeasured a window paces no one. A rest near a reset
  ends in time to work what is left. After the weekly reset nothing measured in
  the old week counts (its readings, its burn per unit of load, the pace a
  pause was held at, its target decision), and subagent holds are lifted.
  While pacing holds an agent its tab shows **SLOWED** (**PAUSED** while it is
  stopped) - and only while the session still runs what pacing set: once the
  user switches model or effort, pacing's record and its subagent cap are
  dropped at the next scan, never shown as "Back to <the old model>" over a
  session running something else. The badge opens why, what it runs now, when it reverts and what
  pacing did, with **Ease one step**, **Skip this window** and, when stopped or
  resting, **Resume now**. An override holds: an eased session takes no new
  step for 30 minutes, and a skipped one is left alone until its window (or,
  when none is judged right then, the account's last paced window) resets -
  never stepped straight back by the next round. A session whose subagents alone are held (no new
  subagents, held tool calls, wrapping up) shows SLOWED too, its popover saying
  what its subagents are held to, and **Skip this window** lifts that hold at
  once. A stopped agent also shows the note with
  **Continue anyway**. Pauses and steps are remembered per window across a
  reload. A prompt sent to an agent pacing holds back - the user pressing
  Enter, or PADE's own handoff request - takes it over at once: that turn keeps
  the slower model and effort, but a pause lifts, the hook lets every tool call
  through (its subagents' included, and new subagents may start), and pacing
  leaves the run alone until the agent goes quiet - background agents it
  launched included, not just its main turn - then paces it again. The
  fresh agent a handoff starts is left alone while it reads the handoff doc -
  its first two minutes of work, or its first turn if that ends sooner - so
  pacing can stop it mid-task, but never before it knows what it continues.
  **Shadow phase of the backend engine:** each scan also reports the window's
  sessions and the decisions the loop took to the backend, which computes what
  it would decide and logs how often that agrees; it changes nothing yet. The
  loop stays the one that decides until the engine is switched on.

- R1.6a.5c ✅ **Resource headroom** (`lib/stores/system/resourceHeadroom.svelte.ts`) - the
  user keeps a share of memory and of CPU free (`prefs.ramHeadroom`,
  `prefs.cpuHeadroom`, off by default, Config > Resource headroom). While less
  than that is free for a few samples in a row, each working agent running
  more subagents than its share is asked, in its own composer, to run fewer at
  once - the work goes on, only narrower - and told when the machine has room
  again. Nothing is held or slowed, unlike usage pacing.
- R1.6a.5b 🚧 **Pacing engine, shadow phase** (`docs/pacing-engine.md`) - the
  pacing decisions are being moved from each window's TypeScript into one Rust
  engine. In this phase the engine only _watches_: every window reports its
  sessions' facts each scan (`pacing_report`), a backend tick reads each account
  once, decides what pacing would do (`src-tauri/src/pacing/engine/decision.rs`) and
  compares it with what the window actually did, writing a bounded log
  (`pacing-shadow.jsonl`) and answering `pacing_shadow_summary`. It writes no
  control file, presses no key and changes no behaviour; switching it on and
  deleting the TypeScript copies is a later, separate change.

### 1.7 Config respect (✅ read, 🚧 edit)

- R1.7.1 ✅ Read/surface agent-native project config: `CLAUDE.md`, `AGENTS.md`,
  `.claude/settings*`, Claude/Copilot `.mcp.json`, Copilot `.github/mcp.json`,
  OpenCode `opencode.json`, Codex `.codex/config.toml`, and Cursor
  `.cursor/mcp.json`.
- R1.7.2 ⏳ Edits round-trip through the same files (no shadow store).
- R1.7.3 ✅ Config reads are scoped to the calling window's registered project;
  two windows never select files through shared process cwd.
- R1.7.4 ✅ MCP monitoring follows the running agent's registered project config.
  Creating or deleting that file, or adding/removing a server name, triggers a
  safe reload: each governed session writes a handoff document before it ends,
  then a fresh instance of the same agent launches and continues from that
  document. A same-name server-definition edit reloads normally; PADE watches
  the pending session's output and intervenes with the same handoff only when
  the agent reports that its MCP reload failed.

### 1.8 Knowledge bank (🔭 for MVP, architected-for)

- Shared, git-backed, two-way (agent writes research; user has full CRUD).

### 1.9 Workspaces & projects (✅ core)

- R1.9.1 Launch modes: open the cwd when it's a project, else the project
  picker (the homescreen, default) or a throwaway **temp workspace** (opt-in
  `startMode`, which resumes the last project on the way when it has chats).
- R1.9.2 Temp workspaces live under the config dir; ADE-owned, so they can be
  deleted, moved (→ permanent), or renamed (→ promoted into the primary root).
- R1.9.2a ✅ **Throwaway lifecycle** - when the last session of a temp workspace
  that never earned a name ends (tab closed by hand, or the agent terminated),
  the window returns to the project picker; the folder is kept. An auto-named
  temp keeps the normal last-session behavior (respawn / agent picker).
  Backend: a per-session reaper thread notices a self-exited agent (Windows
  conhost never EOFs the PTY reader on its own) and drops the session, which is
  what fires `pty://exit`.
- R1.9.2b ✅ **Unused-temp cleanup** - the picker's "On launch" section offers
  Off / 7 / 30 / 90 days (default Off). A temp workspace unused that long - not
  opened, and not open in any window - is deleted on the next picker refresh;
  pinned temps are never deleted.
- R1.9.3 ✅ **Auto-naming** - after first meaningful activity (≈3 distinct files
  touched) PADE asks **Microsoft Copilot, and nothing else**, for a short name:
  no coding agent's usage is ever spent on one. With Copilot unavailable the
  workspace keeps its temporary name. The name shows in the topbar and the
  picker; disabled via `prefs.autoNameTemp`.
- R1.9.3a ✅ **Relabel in PADE** - the user can give a temp workspace any label
  (one line, ≤ 60 characters, any script) from the left rail (a project row's
  kebab), the top-bar Save card's Relabel button, or the picker's Recent row
  menu. Like auto-naming it is display-only - the folder keeps its path - and a label the
  user sets always wins: auto-naming never replaces an existing label, enforced
  in the backend as it saves.
- R1.9.4 ✅ Copilot (Windows) as the only live-session name source (a session
  pacing holds is not renamed) and
  agents-dashboard summarizer: the copilot.com chat hub with a token from
  `msalruntime.dll` for the signed-in personal Microsoft account (`copilot.rs`).
  A chat is named once, then renamed only when what the person asks changes topic
  (decided locally from the Claude, Codex or Copilot log, spending nothing; the
  other agents keep their first name), or when ✦ is turned on by hand. A reply no name can be made of is not asked for again until then. Names keep any script.
  Free allowance is 50 messages a day, so a summary is asked for only while the
  dashboard is on screen and the window the user is in (never minimized, behind
  another window or another app): one at a time, the stalest due session first,
  never twice about an unchanged transcript, and an unusable reply is not retried
  until the transcript changes. Once the allowance is spent Copilot stands aside until the reset it reports (an hour when it reports none). A name is never asked of
  anything else, and with the allowance spent every AI-named session shows its
  agent's name and AI naming is switched off and unclickable until it returns, when each switch comes back as it was; on a Copilot failure the dashboard's summary alone falls back
  to a different LLM: every installed agent CLI with a headless mode,
  the session's own first, until one answers.
- R1.9.5 ✅ **Move / rename re-points every linked reference** (`refs.rs`). Moving
  or renaming a workspace rewrites the old→new path everywhere it's remembered:
  the agent memory dir (`~/.claude/projects/<encoded-cwd>`; Codex/Gemini TODO),
  IDE recents **gated on the project's marker dir** (`.idea` → JetBrains recents +
  `.idea/*.xml`; `.vscode` → VS Code; `.vscode`/`.cursor` → Cursor - `storage.json`
  - the `state.vscdb` SQLite recents, via `rusqlite`), and **node_modules** links
    with absolute targets under the old path (pnpm junctions via `mklink /J`).
- R1.9.6 ✅ **Live-agent lock handling on move/rename** - an agent holding the dir
  as cwd locks it (Windows). PADE kills the sessions under it (remembering the
  live ones), does the move/rename, then **resumes** the live ones on the new path
  seeded with `continue`; idle/exited sessions stay closed.
- R1.9.7 ✅ **IntelliJ-style path completion** in the add-root field: while the
  suggestion list shows, exactly one option is always selected - the top by
  default, and across re-filters by the formula
  `next = survivorIndex ≥ 0 ? survivorIndex : min(previousIndex, lastIndex)`
  (a surviving option keeps its selection at its new position; a vanished one
  falls to the nearest remaining position). Enter accepts the selection; Tab
  accepts and drills into sub-folders; a cleared field forgets the selection.
  Ctrl+Space fills the next path segment as far as every matching folder on
  disk agrees (the only match plus a separator, or the prefix the matches
  share - read off every match, not the capped list), then shows the list.
- R1.9.8 ✅ Selecting a root (adding one in Root folders) auto-fills it as the
  composer's new-project and Clone **Location**; removing that root clears
  it. The chosen root prints in full - a long path wraps in the Location row,
  never truncates.
- R1.9.9 ✅ **The composer's project menu** - recent and scanned projects in
  a list that scrolls but never shrinks below 30px, then a non-scrolling
  foot with three ways in behind an ARIA pill tablist (arrow keys switch tabs
  - `lib/ui/roving-tabs.ts`; panels stay mounted - typed state survives
    switching - and slide in from the side the selection moved toward, pure
    CSS, instant under reduced motion). Clicking a tab or typing in a field
    keeps the menu open; a pick closes it. Keyboard: opening focuses the first
    project row (the selected tab when there are none); Up/Down walk the rows,
    one Tab stop; Tab moves to the selected tab, Left/Right switch tabs, Down
    from New steps into its items, and Tab from a tab enters the open panel's
    first field; Escape closes and returns focus to the trigger:
  - **New** - "New project in {root}/" per root, naming the project in the
    composer and creating it on Start ("Create and open"), or a throwaway
    workspace.
  - **Open** - choose an existing folder: monospace path input with Browse…
    (Tauri dialog); "Use this folder" is existence-gated through the debounced
    `workspace_probe_path` check and makes the folder the composer's project,
    which Start opens with the typed prompt and agent. A folder dragged from Explorer or an IDE
    onto the field fills its path (native Tauri drag-drop events carry the
    absolute paths the web API withholds; the field highlights while a drag
    hovers it).
  - **Clone** - gated on git being installed (`vcs_git_installed`; when
    missing, a warning card offers "Install Git…" and "Re-check"). Repository
    URL + "Clone into" the same root select; the typed URL is probed live
    (`vcs_probe_remote` - a debounced `git ls-remote`) and the folder name
    auto-fills only once the repository answers, until edited. "Clone" runs
    the clone right there; the cloned folder becomes the composer's project,
    which Start opens with the typed prompt and agent. An
    unreachable repository says so under the field. An SSH-style URL with no
    SSH key on disk
    (`vcs_has_ssh_key`) falls back to an HTTPS-credentials panel - the
    credentials are used for that one `git clone` and **never persisted** (the
    saved remote is scrubbed back to the clean URL; error text is sanitized;
    `GIT_TERMINAL_PROMPT=0` prevents hidden prompts).
- R1.9.10 ✅ **One place for projects: the left rail.** The rail lists every
  project - pins first (drag to reorder), then this window's project, the
  recents and any project holding chats - each as a rich row (language icon,
  name, temp badge, branch, path, last-accessed age, language bar, chat count,
  a check on this window's project or a mark on one another window has open)
  with its chats and recorded agent conversations nested under it, a + for a
  new chat and a kebab (pin, relabel, rename folder, remove, delete directory).
  The recorded conversations stay live: a conversation started, renamed,
  grown or handed off to a successor shows up within about a second, without
  reopening anything.
  A long name wraps to two lines instead of clipping, and the row's hover
  bubble carries the full name and the path. A search on top filters by name
  or path (Ctrl+P focuses it from anywhere, Enter opens the first match), and
  the head's menu holds Open a project, Rename this folder, Empty window,
  Throwaway workspace and Agents dashboard. Picking a project focuses the
  window that has it in front; Ctrl/Shift-click opens it in a new window. The
  top bar's project chip keeps only what has no other home: saving a temp
  workspace and the open-windows list.
- R1.9.11 ✅ **Many projects per window.** Picking a project row (or its +)
  starts a new agent session in that project beside every session already open
  - even when the project already runs one - and brings it to the front;
    nothing is stopped. Picking a recorded conversation resumes it in a new
    session (or selects the session already running it), a persisted chat is
    relaunched on its conversation, a live chat is selected. The window's project
    context - top bar, Change Feed, repository, tasks, editor launcher, title,
    address - follows the active session; switching never restarts a terminal.
    The tab strip shows the front project's sessions; the rail is the switcher
    across projects. Closing a project's last session hands the front to another
    project; only the window's very last session returns it to the picker or
    respawns an agent.
- R1.9.12 ✅ **Every live session in the rail, across windows.** The rail marks
  each project's live sessions - this window's, and the ones other PADE windows
  run (with the window glyph and their status) - and never also offers a running
  session as one to resume. Clicking a session another window runs focuses that
  window and brings the session forward there; when a window closes, its
  sessions turn back into resumable rows at once.
- R1.9.13 ✅ **Move sessions between windows.** Ctrl/Shift-click on a live
  session moves it - the same process, still running - into a new window;
  on a persisted chat or recorded conversation it opens a new window on its
  project that relaunches or resumes just that one. With more than one window
  open, the top bar's open-windows list offers "Merge into" on every other
  window's row (and one "Merge into {window}" item when exactly one other is
  open): every session of this window moves there still running, the
  previously active one in front, and this window closes.

### 1.10 External tool launchers (✅)

- R1.10.1 **IDE menu** - open the active project in an installed editor (`ide.rs`;
  VS Code + its forks (Cursor, Antigravity, Windsurf, VSCodium), JetBrains
  family, Zed, Sublime…). ✅ Ranked by project kind, and ✅ a user-set
  **editor-rules** engine (project kind → chosen editor + a fallback, persisted
  in prefs) resolved rule → fallback → auto-rank. The fallback is any installed
  general-purpose editor the user selects in the project picker; VS Code is one
  option, not an algorithmic special case. The top-bar selector always has a
  drop-down, whose final action reveals the active project in the file explorer.
- R1.10.1a ✅ **Hybrid-aware ranking** (research-backed: Linguist / Nixpacks /
  Buildpacks / JetBrains compare-matrix). Ecosystem manifests are probed in the
  root and one level down (`src-tauri/Cargo.toml` counts); markerless web roots
  are also recognized from `index.html`, or a browser `manifest.json` containing
  `manifest_version`. A bounded, per-file **source census** excludes generated,
  vendored, and build output. Each manifest owns its nearest source files and
  expands its required editor coverage to every language co-located in its main
  source branch, so a web/Rust application requires a generalist while Python
  automation under a separate scripts branch does not veto WebStorm. With no
  manifests, every observed source kind is required; if there is no recognized
  source kind (for example, a text/Markdown-only folder), only general-purpose
  editors are eligible and the configured fallback leads. The same ownership
  rule applies across all registered ecosystems; it has no framework-name
  exceptions.
- R1.10.1b ✅ Project language icons are detected lazily for visible project
  rows through one normalized, batched frontend cache. A newly created empty
  workspace listens to the existing filesystem feed until its first registered
  project marker appears; that same cached result updates language consumers,
  refreshes editor ranking once, and retires the detector without polling.
- R1.10.1b3 ✅ **One fallback chain picks a row's icon**, in this order; the
  first step with a usable picture wins, and an unreadable or invalid candidate
  gives way to the next candidate, then the next step:
  1. the icon the root's ecosystem declares;
  2. in a workspace, the main app member's declared icon;
  3. the README's header logo - the first image near the top that says logo or
     icon, carries the project's name or is drawn small, and is not a badge or
     screenshot; a GitHub link into this same repository reads the local file;
  4. a tracked file that says it is the logo by its name or folder (logo, icon,
     favicon, brand), conventional and shallow places first, vector preferred;
     dependencies, build output, tests, examples, documentation, screenshots,
     other brands' names, banner shapes and icon sets are excluded (a folder
     that is no git checkout is believed only in conventional places);
  5. the dominant language's logo;
  6. the plain folder.
- R1.10.1b4 ✅ An own icon fills the row's icon box; its fully transparent
  margins are cut off first, without drawing beyond the box's device pixels.
- R1.10.1b2 ✅ **A project row shows the project's own icon** where it declares
  one, over the language logo: WXT and browser extension icons, VS Code and
  IntelliJ plugin icons, Tauri / Electron / Wails app icons, Flutter, Android
  launcher and Apple asset-catalog icons, .NET `ApplicationIcon` / MSIX logos /
  `PackageIcon`, a website's favicon (linked, conventional, or web manifest),
  and Cargo bundler, Briefcase, PyInstaller and `.rc` declarations. A workspace
  whose root declares none uses its main app member's. Of several sizes the
  closest one that needs no upscaling wins. The language logo draws first and is
  swapped when the icon lands; nothing declared or readable keeps the logo.
  Only files inside the project are read (no links followed, nothing run or
  fetched, size and walk caps); PNG, SVG, ICO, WebP and JPEG are accepted by
  their bytes and shown only through `<img>`. Not covered: adaptive-only
  (XML) Android icons, `.icns`, and icons only a build plugin generates.
- R1.10.1c ✅ **Change requests from the editor** - a folder opened in a GUI
  editor from PADE offers that editor its agent session through the IDE bridge
  (`workspace/ide/bridge`): a discovery file in PADE's data folder names a local
  named pipe, a per-process token and the session. The code walkthrough
  extensions' **Request a change** sends text that is typed into the session as
  if typed in PADE - after what the user is typing, one request at a time - and
  learns whether it was delivered. Only folders opened from PADE are published,
  and the session offered follows the one in front for that folder. Security:
  the token lives only in the user's own data folder and is compared in constant
  time, the pipe refuses remote clients and cannot be squatted, a wrong token
  gets no answer, only sessions this app published are reachable, and the text
  may hold no control character but newline and tab (64 KiB at most).
- R1.10.2 ❌ **Design menu** - removed from the top bar (the user's call). The
  backend's `design.rs` roster and its `design_tools` / `design_open` commands
  go with the next backend change.
- R1.10.3 ✅ **Agent usage meter** - shipped as the top-bar meter; see 1.6.
- R1.10.4 ✅ **Task-runner dock** - runnable tasks parsed from manifests
  (`package.json` scripts, Cargo/Make/pyproject, the C++ build systems, .NET,
  Go, Gradle/Maven) launch as tracked **runners**
  (`runner.rs`, `std::process`) that stream their output live into a bottom dock
  (not a throwaway tab), with stop and **pipe-output-into-an-agent** (via the PTY).
  Auto-synced with the files; monorepo-aware (multiple manifests).
  A project's own verbs are read **from the manifest the panel watches, never
  from what it imports**: `<Target Name="…">` counts in a `.csproj`, but the same
  target moved into a `Directory.Build.targets` or `Package.targets` beside it
  does not appear - nothing watches that file, so the list would go stale the
  moment it changed. A project that wants its target on the panel declares it in
  the project file.
- R1.10.5 ✅ **Discord Rich Presence** - report PADE on the user's Discord profile
  as **"Playing PADE"** (`discord.rs`, pure-`std` IPC over Discord's local socket -
  no crate), with an **opt-in toggle** and an **option to show the open project's
  name** (both in the picker's settings). Best-effort: with Discord closed the
  backend fails quietly and the UI never sees it. The connection is reused and the
  run's start timestamp held steady so the profile's elapsed timer doesn't reset on
  a project switch. Displaying requires a registered Discord `APPLICATION_ID` (a
  documented constant) and, for the icon, a `pade` art asset. 🔭 per-agent detail
  line, idle/away states.

## 2. Non-functional requirements

- R2.1 **Performance** - native core (Rust); web build reuses logic as WASM,
  renders via WebGPU. Small binary (`opt-level=s`, LTO, strip).
- R2.2 **Theming** - Material 3 Expressive, light/dark graded, follows OS. Tokens
  only. Config picks two things apart: the **Theme** (Light / Dark / Auto, which
  follows the OS) and the **Skin** (Default / Cyberpunk), a token set laid over
  whichever theme is on. Settings saved when Cyberpunk was a fourth theme read
  as Auto with the Cyberpunk skin. Further skins (🔭) swap the token set.
- R2.3 **Fonts** - JetBrains Mono (code/terminal), **Figtree** (expressive UI sans),
  both **self-hosted** `woff2` (no runtime CDN); configurable.
- R2.4 **UI** - simple by default (terminal + feed); other panels summon-on-demand;
  🔭 multi-monitor tear-off (native windows).
- R2.5 **i18n** - 🔭 full Unicode + RTL (Hebrew/Arabic bidi).
- R2.6 **Deployment** - one codebase → desktop (Tauri) and 🔭 web (headless core).
  ✅ The desktop app ships **only as a signed MSIX** per GitHub release:
  `PADE-<version>.msix` (also `PADE.msix`), the public `PADE.cer` that trusts
  it and a `PADE.appinstaller` feed. Windows updates an MSIX install on each
  start, so PADE has no updater of its own there; the package declares "Open in
  PADE" in its manifest and shares an unpackaged copy's settings and agent
  config (write virtualization off). There is no portable exe, MSI or winget
  package. Every push to `main` is released (`docs/releasing.md`).
  ✅ A published copy that is **not** packaged (an old exe or MSI install) polls
  `docs/updates.json` on `main` and, when it names a newer version, says
  "PADE now ships as an MSIX package - install it from the latest release" in
  Config → Updates and as a toast, with a link to the release page (no
  download, swap or elevation). Development builds never nag; the opt-out
  **Check for updates** switch turns the check off.
- R2.7 **Open source** - Apache-2.0; TS plugin SDK (🔭); public RFCs.

## 3. Architecture (SoC map)

```
Frontend (Svelte)          Rust core (Tauri)
  lib/ipc/         ──IPC──▶  pty.rs        (terminal)
  lib/validate.ts            runner.rs     (task-runner dock)
  lib/code/diff.ts           watcher.rs    (change feed)
  lib/stores/*/*             vcs/          (git review + restore + clone)
  panels/*.svelte            ide.rs        (editor rules)
  theme.css                  usage.rs      (subscription)
                             lib.rs        (wiring only)
```

All backend access goes through `lib/ipc/` (`sendMessage` / `onMessage`), zod-validated at the boundary
(DRY). **User input** is validated the same way at entry via `lib/validate.ts`.
Cross-component state lives in `lib/stores/*`. Each panel is one concern (SoC);
panels lazy-load (tree-shaking). Internal modules import via the `@/` alias.
