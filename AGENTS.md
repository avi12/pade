<!-- The one set of instructions for every coding agent. CLAUDE.md only
     imports this file, so Claude Code and the agents that read AGENTS.md
     follow the same rules. Edit the rules here, never in CLAUDE.md. -->

# ADE - engineering principles (always apply)

These are non-negotiable for all work in this repo.

1. **DRY - single source of truth (SSOT)** - Don't Repeat Yourself. Every piece of
   knowledge - logic, config, **and derived/displayed state** - has exactly one
   authoritative home; everything else _reads from it_, never re-derives it. Extract
   shared logic into a single module (e.g. the Tauri IPC messaging layer, the M3 tokens, the
   VCS abstraction) rather than copy-pasting. And when the same value is shown or
   acted on in two places - e.g. the project's chosen editor in the top-bar launcher
   and in the Change Feed's "reveal in <editor>" - both must resolve it through the
   one source; computing it independently in each is exactly how they silently drift
   out of sync (top bar says "VS Code" while the feed reveals in WebStorm). Before
   writing a helper or recomputing a value, check whether one already exists.

2. **SoC** - Separation of Concerns. Each module/component owns one concern.
   - Rust: PTY, watcher, VCS, usage each live in their own module; `lib.rs` only
     wires them.
   - Frontend: one Svelte component per panel; shared state in `lib/stores`, all
     backend calls funnel through `lib/ipc` - `sendMessage(Command.x, data)` /
     `onMessage(EventType.x, ({ data }) => …)` from `@/lib/ipc/messaging`, shaped
     like `@webext-core/messaging`. UI never talks to Tauri directly. A new Rust
     command or event gets its `Command` / `EventType` member and its
     protocol-map entry in the `lib/ipc/domains/<domain>.ts` that owns it (the
     drift-guard test fails until it does), while its payload's zod schema lives
     in `lib/types/<domain>.ts` and the domain file only references it;
     a helper on top of `sendMessage` exists only when it adds behaviour (e.g.
     `sendSettingsMessage`), never as a pass-through wrapper.
   - No file over ~500 lines of non-test code: split by concern into a semantic
     subfolder (never one named `release/`, it is gitignored). `bun run lint:size`
     enforces it against `scripts/file-size-baseline.json`, which only shrinks -
     a new file over the limit, or a baselined file that grows, fails; tighten
     with `bun run lint:size --update`.

3. **Tree-shaking** - keep the bundle lean. Use named ESM imports (never
   `import * as`), no side-effectful barrel files, `import type` for types, and
   lazy-load heavy/optional panels so unused code is dropped.

4. **Document requirements & architecture** - software requirements live in
   `docs/` (see `docs/requirements.md`) and the persistent memory. Update them
   when scope changes; code and docs stay in sync. **`ARCHITECTURE.md` is part of
   this contract**: whenever you add, split, rename, or meaningfully re-scope a
   module - or change how the layers talk (a new IPC command, a new cross-module
   flow) - update `ARCHITECTURE.md` in the same change so its module map, prose,
   and mermaid diagrams never drift from the code. A structural change with a
   stale architecture doc is an incomplete change.

5. **Digestible commits** - small, single-purpose commits with a clear message.
   One feature or refactor per commit; never mix a refactor with a feature. Each
   commit compiles. Conventional-commit style (`feat:`, `fix:`, `refactor:`,
   `docs:`, `chore:`).
   **Commit proactively**: once a change is complete and its gates are green - a
   bug fix, a feature, a refactor, a doc update - make the digestible commit(s)
   for it in the same turn, without waiting to be asked. Don't leave finished,
   verified work sitting uncommitted. When several unrelated changes have
   accumulated, split them into one focused commit each (hunk-stage if they share
   a file) rather than a single mixed blob. Then **push** those commits in the
   same turn - proactively, without waiting to be asked - so `main` on the remote
   never lags behind completed, verified work.
   **Every push is released.** Once the commits are pushed, cut a GitHub release
   in the same turn with `bun run release <version> <notes-file>` (see
   `docs/releasing.md`): bump the patch version by default (minor for a feature
   users would notice); the notes file holds the **changelog highlights** -
   plain sentences for users, no file names - and the script appends the link to
   the full commit range, attaches the signed `PADE.msix`
   with its `PADE.cer` and `PADE.appinstaller` feed, and
   publishes the update manifest unpackaged copies poll for their notice. A push of docs-only or
   tooling-only commits with nothing a user would see still gets a release, its
   highlights saying so in one line.

**Strong types at every Rust boundary** - the Rust side of the zod rule. A
`#[tauri::command]` parameter, a parsed file or a vendor payload is a type that
can only be built valid: a `util::validated` newtype (or a new one declared the
same way, with `#[serde(try_from)]`), an enum for a closed set, a serde struct
instead of walking a `serde_json::Value`. Never a bare `String` or number that
is checked, or not, further in.

6. **Modern & performant** - use current language features and best practices:
   - TypeScript: `strict` mode, `import type`, discriminated unions, `satisfies`,
     no `any`. Prefer immutable data and pure functions.
   - Runtime validation: use **zod** at every trust boundary (all IPC responses
     from Rust). Define one schema per payload and derive the TS type with
     `z.infer` - schema is the single source of truth, never a hand-written
     `interface` alongside it.
   - Validate **user input** too: every free-text field / form value is a trust
     boundary. Parse it through a zod schema (trim, length cap, shape) at the
     point of entry via `@/lib/validate` (`parseInput({ schema, raw })`, or
     `schema.safeParse` when you need the error to show), before it reaches logic
     or the backend. Never pass a raw `input.value` onward.
   - Path aliases: import internal modules through the `@/` alias (→ `src/`) -
     `@/lib/ipc/messaging`, `@/panels/Terminal.svelte` - never a relative `./` or `../`
     chain. Configured once in `vite.config.ts` (`resolve.alias`) and
     `tsconfig.json` (`paths`). Third-party packages stay bare imports.
   - File names: plain `.ts` modules are **kebab-case** (`usage-groups.ts`,
     `tab-shortcuts.ts`, `agent-icon.ts`), and so are their colocated `.test.ts`.
     Svelte-related files keep their existing casing - components stay PascalCase
     (`UsageMeter.svelte`, `Icon.svelte`) and rune-store modules stay camelCase
     (`usageResume.svelte.ts`, `handoff.svelte.ts`). The exported identifiers are
     unaffected: a kebab-case file still exports a camelCase `contextLevel()`.
   - Reuse relentlessly (TS & Rust): factor shared logic into one function and
     call it; a validated-`invoke` wrapper, `is_on_path`, `lookup` - extend these
     rather than re-deriving. If you write similar code twice, stop and extract.
   - CSS: logical properties, `gap`, container/`clamp()` sizing, nesting,
     `color-mix()`, custom properties. No hard-coded magic numbers where a token
     exists. No heavyweight frameworks - hand-authored M3 tokens only. In Svelte,
     never use a `style="…"` attribute - bind dynamic values with the `style:`
     directive (`style:--x={v}`, `style:anchor-name="--a"`). Prefer the individual
     `translate` / `rotate` / `scale` properties over the `transform` shorthand
     (and transition each one individually) so composited transforms never clobber
     each other. Never hand-write vendor prefixes (`-webkit-…`) - author the
     standard property only.
   - Popovers/menus: use the native popover API (`popover` + `popovertarget`)
     with CSS anchor positioning so they light-dismiss on outside click - not a
     JS-toggled dropdown.
   - Performance first (virtualize long lists, debounce, GPU rendering, lazy
     panels) - but never at the cost of readability. Clear beats clever.
   - Treat hot paths as a budgeted contract: identify the actual event/data path
     first, keep the work bounded, and preserve ordering, cancellation, and
     lifecycle behavior when coalescing frontend work. Do not make a live terminal
     or hidden session stale merely to reduce paints.
   - Tauri commands off the UI thread: a `#[tauri::command]` that does process,
     network, or non-trivial filesystem work MUST be `async fn` - a synchronous
     command runs on the MAIN thread, so any blocking inside it stalls the Win32
     message pump and the window goes "Not Responding". Long waits (a usage
     fetch, a clone) additionally run under `tauri::async_runtime::spawn_blocking`;
     only a pure in-memory/registry lookup may stay sync.
   - Rust concurrency: an app-wide mutex is only a registry lookup. Clone the
     session handle and release that lock **before** filesystem I/O, PTY I/O,
     process polling, process-tree termination, or other potentially blocking
     work; synchronize only the affected session resource afterwards. When a
     background worker can outlive a removed-and-recreated id, use object identity
     (for example `Arc::ptr_eq`) so it cannot affect the replacement.
   - Keep hot buffers bounded without repeated full-buffer copies. Advance a
     validated offset/ring buffer and compact amortizedly; expose only the active
     slice at the boundary. For aggregate filesystem work, stream rather than
     allocating an entire file, and reuse metadata already read for the same event.
   - Prefer deterministic, behavior-focused tests for every optimization: assert
     replay/order and UTF-8 edge cases for stream changes, and retain the same
     externally observable result before optimizing an internal representation.
   - No empty `catch` clauses. Let an error propagate when no local recovery is
     required. When a failure is genuinely expected, make the recovery explicit
     (a fallback state, retry/teardown, or user-visible diagnostic); a comment
     that merely says it is ignored is not error handling.
   - Early returns: prefer guard clauses that bail out early over nested
     `if`/`else` pyramids, wherever it makes the happy path read top-to-bottom.
   - `for…of` over `.forEach`, a `for` loop over `.reduce()`: reach for a `for…of`
     loop instead of `Array.prototype.forEach`, and a plain `for`/`for…of`
     accumulation instead of `.reduce()` - they read top-to-bottom, allow
     `break`/`continue`/`await`, and keep the control flow visible where a chained
     callback hides it. Pure, side-effect-free transforms (`.map`, `.filter`) that
     read clearly are still fine.
   - Avoid nested `try`/`catch`: flatten it with early returns or an extracted
     function so each `try` guards exactly one concern - never a `catch` inside a
     `catch`.
   - Object params: a function taking two or more arguments takes a single
     destructured object param (`fn({ a, b })`) instead of positional args, and
     reduce/reuse the param types (`z.infer`, shared interfaces) where applicable.
   - No `void` operator - **always `await`**: never write `void promise` to
     fire-and-forget, not even as a stopgap while iterating - write the `await`
     (or the named `async` wrapper below) in the first draft. When a
     later step or shared state depends on the promise, `await` it so ordering is
     guaranteed. When it is a genuinely independent side effect, still don't reach
     for `void` - extract a **named `async` function** whose body `await`s the work
     (each callee owning its own error handling so the promise never rejects) and
     call that function, or drive it from an `async onMount`. The name states the
     intent where `void` only hides it. `void` is banned outright in TS and Svelte.
   - `String.replaceAll`: use `replaceAll` (not `replace` with a `/g` regex) for
     global replacement - it states the intent and reads clearer.
   - `await` over `.then()`: use `async`/`await`, never a `.then()`/`.catch()`
     chain.
   - No stray timers: avoid `setTimeout`/`setInterval` unless genuinely necessary
     (a real debounce, a deliberate delay, a poll with no event to hang off). Prefer
     event- and lifecycle-driven timing - a transition's `outroend`, an
     `animationend`, `onMount`/`onDestroy`, a `ResizeObserver`/`IntersectionObserver`
     - and let CSS own durations and easing. A timer used to "wait for the
       DOM/animation to settle" is a smell: hook the real signal instead.
   - No IIFEs: never immediately invoke a function expression - async or not,
     `(() => {…})()` / `(async () => {…})()` are out. Give the function a name and
     call it. To kick off async work from a lifecycle, use an `async onMount` (and
     tear it down in `onDestroy`) or a named `async` function called from the
     effect - never an anonymous self-call.
   - Enums over magic strings: never compare against a bare string literal. Model
     the closed set once - a Rust `enum`, or a TS `z.enum`/`as const` union - and
     compare against its members (`kind === ChangeKind.Created`, not
     `kind === "created"`). One authoritative definition, no scattered literals.
     The one exception is the closed set's _own definition_: the string values
     inside the `z.enum` / `as const` / `IdeId` object literal that declares the
     set are allowed to be hardcoded there - that file is their authoritative
     home. A literal is only "magic" once it appears a second time somewhere that
     should have referenced the member instead.
   - Name your conditions: when an `if`/`while`/ternary test isn't self-evidently
     what-it-checks, extract it into a descriptively-named boolean first
     (`const isTempWorkspace = …; if (isTempWorkspace)`), so the happy path reads
     as prose. Inline only conditions that are already obvious.
   - Prefer names over comments: make the code self-documenting - reach for a
     descriptive variable, function, or boolean name before a comment. Avoid
     comments unless absolutely necessary; reserve them for a non-obvious _why_ a
     name can't carry, never to restate _what_ the code does. Especially: never
     write a comment above an `if` to explain its condition - name the condition.
   - Full words, no abbreviations: name variables, functions, parameters, types,
     CSS classes, and CSS custom properties with complete, spelled-out words -
     `index` not `idx`, `button` not `btn`, `previous` not
     `prev`, `configuration` not `cfg`, `column` not `col`, and
     `--radius-small` / `--on-surface-variant` / `--font-monospace` not
     `--r-sm` / `--on-surface-var` / `--font-mono`. A descriptive full-word name
     always beats a terse one; the only exceptions are a bare loop counter (`i`),
     an event-handler parameter (`e`), the two prefixes below, and domain
     terms/initialisms conventionally written short (`ui`, `id`, `url`). Applies
     in TS, Rust, and CSS alike.
   - Naming prefixes and cases: a DOM element takes the `el` prefix
     (`elButton`, `elTerminal`); an index takes the `i` prefix (`iSession`), or
     a bare `i` in a loop or higher-order callback; a boolean takes `is`
     (`isLoading`), phrased positively (`isEnabled`, never `isDisabled` /
     `isNotEnabled`). Variables and functions are `camelCase`; module-level
     constants are `SCREAMING_SNAKE_CASE` (Rust: its own conventions -
     `snake_case` items, `SCREAMING_SNAKE_CASE` consts, `is_` booleans).
   - Hardcoded values: a string becomes an enum member, or a descriptive
     `SCREAMING_SNAKE_CASE` constant when no enum fits; a number always becomes
     a descriptive `SCREAMING_SNAKE_CASE` constant.
   - Inferred return types: let TypeScript infer a function's return type -
     never write it explicitly. Likewise never annotate a callback parameter
     whose type is already inferred from its context.
   - Inline one-off variables (assigned once, used once) when it stays
     readable - but keep one extracted when it names a magic value or documents
     an otherwise opaque expression. In Svelte, inline single-use functions.
   - Functional, shallow code: prefer pure functions and immutable data, and
     minimize indentation (guard clauses, extracted helpers).
   - Object params, exemptions: key/value-style accessors (first arg a key,
     second its value/operation/options) and signatures the caller doesn't
     control (HOF callbacks, event handlers, Promise executors, Svelte
     snippet/action/lifecycle params, library-dictated signatures) stay
     positional. Reuse an existing type for the object shape when one fits;
     never invent a named type just to convert.
   - zod for loose data: any multi-clause shape/range/format check (`typeof`
     chains, `"x" in obj` guards, bounds combos, ad-hoc regex on external
     payloads) becomes a module-level zod schema + `safeParse`, with bounds from
     the existing constants via `.min()` / `.max()`. Reuse an existing schema
     (and its `z.infer` type) before authoring one; a schema consumed only for
     its type stays un-exported. Import `z` only from `@/lib/zod` (it sets
     zod's `jitless` mode, which PADE's CSP needs, before any schema is built),
     never from `"zod"`. A `safeParse` result takes one of two forms:
     validity only - a module-level `is`-prefixed check from `@/lib/zod-guard`
     (a type guard for an `unknown`, `createCheck(schema)` for a value already
     of the schema's type), reusing the shared ones there (`NonEmptyText`,
     `isText`) and in `@/lib/validate` (`isProjectName`, `isCloneUrl`);
     `.data` / `.error` consumed - store it as `parsed`
     (`parsed<Subject>` when one scope holds several) and guard on
     `parsed.success`, never `result` / `<x>Parse`.
   - Flow-gating buttons carry both `disabled={!condition}` and a guard in the
     handler (`onclick={() => condition && onNext()}`), reusing the one
     `$derived` condition.
   - Motion always respects `prefers-reduced-motion`: CSS gets a reduced-motion
     override, and Svelte/JS transitions collapse their duration through
     `motion.ts`.
   - Text: no em dashes anywhere - code, comments, docs or UI copy; use a plain
     hyphen. UI copy is informal and has no full stop at the end of a message.
   - After any change that removes or rewires code, run the fallow audit and
     clean up what it flags as newly unused (imports, helpers, exports, files) by
     hand. An export used only within its own file is an over-export: drop the
     `export`.
   - Directories with too many files are grouped into semantic subfolders
     (by feature or concern), not left as one flat list.
   - Font sizes in rem: every `font-size` is in `rem` (or `em`/`%`, and `vw`
     or `cqi` only inside a fluid `clamp()`), never `px` - stylelint's
     `declaration-property-unit-allowed-list` enforces it. `1rem` is the
     user's browser base (the root is `100%`), so a size reads as designed;
     the Appearance font-size knob (`--ui-scale`) reaches what is sized off
     `--font-base`, and the terminal. The one px exception is a value that
     must match xterm's pixel grid (`TerminalRtl`'s `--terminal-font-size`).
   - Tabular numerals are the app-wide default, declared once on `body` in
     `theme.css` and inherited - never re-declare `font-variant-numeric` on a
     component. Note it only _asks_ the font for a `tnum` feature and nothing
     warns when the feature is missing: Figtree honors it, Chakra Petch and
     Rajdhani do not. So the Cyberpunk UI stack leads with "Oxanium Digits", a
     digit-only face (`unicode-range: U+0030-0039`) whose figures are one width
     at every weight; letters stay Chakra Petch. A new UI font must be measured
     the same way (equal digit advances with `tabular-nums` set) before it leads
     a stack.
   - Icons live in SVG only: every pictographic icon is an individual `.svg` file
     under `src/lib/icons/` (its one authoritative home) - never a hardcoded path
     string - loaded by `Icon.svelte` and rendered via `<Icon name="…" />`. Never
     inline a raw `<svg>`/`<path>` in a component, and never use an emoji or a
     Unicode pictograph (`✓`, `⚙`, `▶`) as an icon in markup or a string. Need a
     new glyph? Drop a `<name>.svg` in the semantic subfolder of `src/lib/icons/`
     it belongs to (`agents/`, `editors/`, `languages/`, `frameworks/`,
     `formats/`, `tooling/`, `actions/`, `find/`, `layout/`, `panels/`,
     `status/`, `theme/`, `workspace/` - or a new one when none fits) and add its
     name to `ICON_NAMES` in `src/lib/icon-name.ts`, then reference it by name. The name
     is the file's base name wherever it sits, so it must be unique across all
     subfolders (the loader refuses a duplicate). (Bare typographic
     affordances like a `▾` disclosure caret or a `\` path separator are text, not
     icons, and stay as-is.)
   - No `title` attribute: a hover hint is the platform's interest hint
     (`{@attach hint(() => "…")}` from `@/lib/ui/tooltip/hint.svelte`: an
     `interestfor` trigger and a `popover="hint"` the browser opens in the top
     layer, so it is never clipped wherever the trigger sits; a trigger that
     is no interest invoker, such as a mark inside a button or a disabled
     button, opens the same hint from hover and focus),
     never the native `title` tooltip, which ignores the theme and lags. A
     component prop that happens to be named `title` (a dialog's heading) is not
     the attribute and stays. The one exception is an `<iframe>`'s `title`: it
     is the frame's required accessible name, and hovering a frame shows its
     content, never a tooltip. A tooltip that repeats text the element already
     shows appears only while that text is cut short: use `truncationTooltip`
     (`@/lib/ui/tooltip/truncation-tooltip`, which counts an ellipsis or a line clamp),
     never an always-on `hint()` that echoes a readable label.
     `hint()` stays for what the element does not say in words: an
     icon-only button's label, or information it doesn't show.
   - Inline single-use event handlers: a function that handles an event and has
     exactly one use - bound to a DOM `on*` attribute, a `<svelte:window>` /
     `<svelte:document>` event or a component's `on*`/callback prop, or passed
     to an event subscription in plain TypeScript (`onMessage(…, handler)`, an
     `IntersectionObserver` / `ResizeObserver` / `MutationObserver` callback, a
     one-off `addEventListener`) - is written inline as an arrow at that one
     place, never hoisted to a named function. This holds even for
     multi-statement bodies. Name the event parameter `e`
     (`onclick={(e) => …}`). Keep a handler named only when it is genuinely shared
     (bound or called in two or more places) or needs a stable reference (an
     `addEventListener` paired with a `removeEventListener`).
   - Small components: a Svelte component owns one concern. When one grows past
     ~400 lines, or its template trips the fallow complexity gate, extract its
     cohesive sections into child components (and its pure logic into a
     colocated `.ts` module with tests) rather than letting it keep growing.
   - Svelte `$derived`: never wrap a ternary or branching logic in `$derived(…)`
     - use `$derived.by(() => { … })` with `if`/`else` so the branches read as
       prose. Likewise, extract an `@attach` handler to a named function in the
       `<script>` rather than writing it inline in the template.
   - No `window.` prefix: call browser globals bare - `matchMedia(…)`,
     `setTimeout(…)`, `addEventListener(…)`, `location.reload()` - never
     `window.matchMedia` / `window.setTimeout`. The global is implicit; the prefix
     is noise.
   - Always scope CSS: a component's styles live in its own `<style>`
     (Svelte scopes them), never in global `theme.css` or a shared stylesheet.
     That includes a palette's take on one component: write it in that
     component, under `:global(:root[data-palette="…"]) &` - not as a
     global rule reaching into it by class name. Reserve global CSS for
     genuinely cross-cutting utilities many components share by
     token/attribute/name - the design tokens, `[popover]`, the `.ck`
     checkbox, the tooltip bubble's look, the shared field and menu shells,
     the shared keyframes. Avoid `:global(...)` inside a component except to
     key off the root's palette/theme attributes or to style a child
     component that offers no prop for it.

7. **Semantic HTML over ARIA** - reach for the element that already carries the
   role and behavior (`<button>`, `<nav>`, `<dialog>`, `<details>`, `<output>`,
   headings, lists) before adding `role`/`aria-*`. ARIA is the fallback for gaps
   native elements can't express, not the default. Correct semantics first;
   annotate only what's left.

8. **Nested CSS** - use native CSS nesting to keep a component's rules together
   and mirror its markup, instead of repeating long selector prefixes.

9. **Modern platform first; pure HTML & CSS over JS** - always reach for current,
   native HTML, CSS, and JavaScript features (the platform's own capabilities over
   libraries or polyfills), and whenever a behavior can be expressed in HTML or
   CSS, do it there rather than in JS: `:hover`/`:focus-within`/`:has()` state,
   `<details>`/`popover`/`dialog`, CSS transitions and animations, scroll-snap,
   container queries, `accent-color`. For a discrete view or layout change (a
   phase/route swap, a list reflow) reach for `document.startViewTransition` so the
   browser cross-fades or morphs it natively instead of a hand-rolled tween - but
   never wrap a region of **live-reflowing content** (an xterm terminal pane) in
   one: a view transition snapshots then scales the old frame, so a pane that
   repaints on resize ghosts its old text over the reflowed grid. Animate just the
   entering element with scoped CSS there instead. Only add JS when the behavior
   genuinely can't be expressed in HTML/CSS. Less JS = less to ship, parse, and break.

10. **Minimize dependencies** - every third-party package is supply-chain attack
    surface. Prefer implementing a small, well-understood utility yourself over
    pulling in a dep: a formatter, a tiny parser, a debounce, a clamp, an ID
    generator - write it. Reach for a dependency only when the problem is
    substantial, genuinely hard to get right, and the package is well-audited and
    already load-bearing (Tauri, Svelte, Vite, zod, xterm, portable-pty). When you
    do add one, justify why in the commit message and prefer the smallest, most
    trusted option with the fewest transitive deps. **Vendor assets locally** -
    embed fonts (self-hosted `@font-face` + `woff2` in the repo), icons, and other
    static assets rather than loading them from a runtime CDN; no third-party
    origin should be fetched at runtime.

## Project shape

See `docs/requirements.md` for the full MVP spec and `README.md` for how to run.
Stack: Tauri 2 + Rust core, Svelte 5 + Vite frontend, xterm.js + `portable-pty`
terminal, `notify` watcher, Material 3 Expressive theme.

**Writing Rust?** Follow the `rust-best-practices` skill
(`.claude/skills/rust-best-practices/SKILL.md`) - idiomatic naming, error
handling, type safety, ownership, dependency discipline, and testing for the
`src-tauri` backend. Invoke it before writing or reviewing Rust here, or when a
clippy `-D warnings` finding needs an idiomatic fix rather than an `#[allow]`.

## After every batch of changes

1. **Run the linters, and leave zero errors.** Run `bun run lint` (oxlint,
   template-lint, stylelint, clippy at `-D warnings` plus `cargo fmt`, and the fallow
   audit) and `bun run check`. Fix every error, including ones in files you didn't
   touch, before you commit or call the work done. Never silence a rule to get
   past it.
2. **Enforce the engineering principles above on what you changed**, in
   Rust and TypeScript alike:
   - DRY: one source of truth for every value and every piece of logic
   - SoC: one concern per module and per component
   - early returns over nested branches
   - tree-shaking: named imports, `import type`, no side-effect barrels, and
     no exports that are unused or used only in their own file (fallow flags
     them)
   - the rest of principle 6, plus the `rust-best-practices` skill for
     Rust

## Building

Stack: Tauri 2 + Rust core, Svelte 5 + Vite frontend. Windows is the shipping
platform (PADE ships only as a signed MSIX); Tauri builds for the host OS only.

### Prerequisites

- Node 18 or newer, and Bun. The Bun version is pinned in
  `package.json` (`packageManager`), currently 1.4.5.
- Rust stable via rustup.
- Platform prerequisites per Tauri: on Windows, WebView2 (preinstalled on
  Windows 11) and the MSVC build tools.

If `bun` is not recognized in your shell, fix that before building anything:
Tauri's `beforeBuildCommand` spawns `bun run build` as a child process, so
`bun` itself must resolve on `PATH` in the same shell. Verify with
`bun --version` (expect 1.4.5).

### Install and develop

```powershell
bun install
bun run app          # tauri dev: Rust core + native window, frontend on :1430, CDP on :9222
bun run dev          # Vite only, no native window
```

`tauri dev` restarts the app, and every agent session in it, on any change
under `src-tauri/` except what `src-tauri/.taurignore` lists: `Cargo.toml`
and `Cargo.lock`, so a release's version bump leaves the app running. After
changing a dependency, restart `bun run app` by hand.

### Build dirs

The main checkout builds into `src-tauri/target`; agent worktrees under
`.claude/worktrees` share `src-tauri/target/worktree-check`, so paths below
(`target/release/pade.exe`) are there for them. `bun run app` and releases prune
old builds by themselves; `node scripts/prune-builds.mjs --dry-run` shows what a
full prune would remove (`docs/releasing.md`). A new workspace crate needs the
`option_env!("PADE_CHECKOUT")` line the others have (`.cargo/config.toml`).

Dev builds keep line tables for our crates and no debug info for dependencies;
set `CARGO_PROFILE_DEV_DEBUG=full` to step through with a debugger.

### Build the frontend only

```powershell
bun run build        # vite build -> dist/
```

### Build for release (local, publishes nothing)

A plain `bun run app:build` produces an exe WITHOUT the embedded Windows 11
context-menu handler: `src-tauri/build.rs` embeds the handler only when
`PADE_CONTEXT_MENU_HANDLER` points at the built DLL. To get the files that
actually ship, replicate the build steps from `scripts/release.mjs`:

```powershell
cargo build --release --manifest-path src-tauri/Cargo.toml -p contextmenu-handler
$env:PADE_CONTEXT_MENU_HANDLER = (Resolve-Path 'src-tauri/target/release/contextmenu_handler.dll').Path
bun run tauri build --no-bundle
```

Output: `src-tauri/target/release/pade.exe`. Verify the exe before reporting done:

```powershell
$exe = Get-Item 'src-tauri/target/release/pade.exe'
$exe.VersionInfo.FileVersion   # matches `version` in src-tauri/Cargo.toml
(Get-FileHash $exe.FullName -Algorithm SHA256).Hash
```

The version lives in exactly one place: `version` in `src-tauri/Cargo.toml`.
The exe and the Config panel read it from there. Do not bump it for a local
build, and expect a local build to carry whatever uncommitted changes are in
the working tree.

To also pack and sign the MSIX from that build (needs the Windows SDK's
`makeappx`/`signtool` and the signing certificate; touches only `release/`):

```powershell
node scripts/release.mjs --msix-only <major.minor.patch>
```

### Quality gates

Run these before calling work done (see `package.json` for the scripts):

```powershell
bun run check        # svelte-check type gate
bun run lint         # oxlint + template-lint, stylelint, cargo clippy -D warnings + fmt, file-size ratchet, fallow audit
bun run test         # vitest + cargo test
```

Note: `bun run lint:rust` runs `cargo fmt`, which rewrites files. Check
`git status` afterwards and do not keep formatting churn you did not intend.

### Publishing a release (only when the user explicitly asks to publish)

`bun run release <major.minor.patch> <notes-file>` is NOT a build command. It
bumps the version, builds as above, commits `chore(release): <version>`, tags,
pushes, creates the GitHub release with `PADE.msix`,
`PADE.cer` and `PADE.appinstaller`, and pushes the update manifest
`docs/updates.json`. It refuses to run on a dirty tracked tree or with a version that is not newer than
the current one, and it needs `gh` authenticated. Full details:
`docs/releasing.md`.

When the user says "build for release", do the local build above and stop.
Commit, push, tag, publish, and bump the version only on an explicit
instruction to release or ship.
