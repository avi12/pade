# Handoff: C: storage cleanup

State as of 2026-12-04. Sizes are from scans and will drift.

## Done 2026-12-04, with approval

Deleted from `pade` while the dev app kept running (free space 197.5 -> 311.5 GB):

- 1,136 `src-tauri\target\debug\incremental` folders untouched 2+ days (8 recent ones kept)
- `src-tauri\target\release` (next release build is full)
- `.verify\rust-target` (rebuilt on next check)

No further step is approved. The `pade` and drive sizes below are from before this deletion.

## `pade` (385 GB)

- `src-tauri\target\debug`: 284 GB (`incremental` 105, `build` 72, `deps` 60)
- `.claude\worktrees`: 66 GB. Only `agent-ab3676ad3ecec732b` still has git (clean). The other
  folders have no `.git`, so unsaved work cannot be ruled out. Do not delete whole folders unchecked.
- `src-tauri\target\release`: 25 GB

## Whole drive (3,574 GB used, 151 GB free)

- `C:\repositories` 1,301 GB: `pade` 385, `macos-emulator-native` 163, `edge-plus` 89,
  `winui-svelte` 63, `ext-dev-server` 60
- `C:\Users` 927 GB: WSL virtual disk 181, `Downloads` 158, `.android` 35, `Videos` 34
- `C:\kyty` 728 GB: `game\PPSA38500` 541, `game\PPSA03671-app` 183
- `Program Files (x86)` 325 GB, mostly `Steam\steamapps` 311
- `pagefile.sys` 212 GB (was 60 GB; a restart should shrink it), `hiberfil.sys` 37 GB

Folder totals add to 3,762 GB, probably because hard-linked or sparse files count at full size.
The only repository looked inside is `pade`.

## Already deleted, with approval

`.ollama`, `.lmstudio`, Temp (except Claude's folder), `pnpm`, `npm-cache`, Vortex, duplicate
Infamous copies, older JetBrains versions, Recycle Bin.

## Scanner

Rust, read-only, about 100 s for the whole drive. It lives in temporary storage and may vanish:
`C:\Users\Avi\AppData\Local\Temp\claude\5104b7e4e383cbbd\6cae0533-1653-441d-b383-289f626304d9\scratchpad\drive-sizes`

Run: `target\release\drive-sizes.exe C:\`
