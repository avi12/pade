import type { IconName } from "@/lib/icon-name";

// The editors PADE detects - mirrors the launcher ids in
// src-tauri/src/workspace/ide/editor_registry.rs (held there by ide-icon.test.ts),
// so no bare editor-id string leaks into the icon map (enums over magic strings).
export const IdeId = {
  VS_CODE: "vscode",
  CURSOR: "cursor",
  WEB_STORM: "webstorm",
  INTELLI_J: "idea",
  PY_CHARM: "pycharm",
  GO_LAND: "goland",
  RUST_ROVER: "rustrover",
  RIDER: "rider",
  C_LION: "clion",
  PHP_STORM: "phpstorm",
  RUBY_MINE: "rubymine",
  ANDROID_STUDIO: "androidstudio",
  ZED: "zed",
  SUBLIME: "sublime",
  VISUAL_STUDIO: "visualstudio"
} as const;
type IdeId = (typeof IdeId)[keyof typeof IdeId];

// Brand mark per detected editor. Each JetBrains product carries its own
// official icon (the full-colour gradient square, vendored from
// github.com/JetBrains/logos) - the icon name matches the editor id.
const IDE_ICONS: Record<string, IconName> = {
  [IdeId.VS_CODE]: "vscode",
  [IdeId.CURSOR]: "cursor",
  [IdeId.WEB_STORM]: "webstorm",
  [IdeId.INTELLI_J]: "idea",
  [IdeId.PY_CHARM]: "pycharm",
  [IdeId.GO_LAND]: "goland",
  [IdeId.RUST_ROVER]: "rustrover",
  [IdeId.RIDER]: "rider",
  [IdeId.C_LION]: "clion",
  [IdeId.PHP_STORM]: "phpstorm",
  [IdeId.RUBY_MINE]: "rubymine",
  [IdeId.ANDROID_STUDIO]: "androidstudio",
  [IdeId.ZED]: "zed",
  [IdeId.SUBLIME]: "sublime",
  [IdeId.VISUAL_STUDIO]: "visualstudio"
};

const FALLBACK_ICON: IconName = "code";
const ADDED_PREFIX = "added-";

// A user-added editor carries an `added-<exe-basename>` id (see ide.rs), whose
// basename can differ from the launcher id - these aliases bridge the gap
// (`code` → VS Code, `subl` → Sublime, `studio` → Android Studio).
const ALIAS_IDS: Record<string, IdeId> = {
  code: IdeId.VS_CODE,
  subl: IdeId.SUBLIME,
  studio: IdeId.ANDROID_STUDIO,
  devenv: IdeId.VISUAL_STUDIO
};

// Console editors have no brand mark or tint - they get the terminal glyph.
const CONSOLE_EDITOR_NAMES = ["nvim", "hx", "vim"] as const;
const CONSOLE_EDITOR_ICON: IconName = "terminal";

/** The lower-cased executable basename of a user-added editor's
 *  `added-<exe>` id, or null for a detected editor's id. */
function addedBasename(id: string) {
  return id.startsWith(ADDED_PREFIX) ? id.slice(ADDED_PREFIX.length).toLowerCase() : null;
}

/** The canonical editor id behind a detected or user-added id - `added-<exe>`
 *  basenames carry version/bit suffixes (`webstorm64`) and often contain the
 *  launcher id (`sublime_text`), so known ids match by inclusion. Null for a
 *  console editor or anything unrecognised. */
function canonicalIdeId(id: string) {
  const direct = Object.values(IdeId).find(value => value === id);
  if (direct) {
    return direct;
  }

  const basename = addedBasename(id);
  if (basename === null) {
    return null;
  }

  const known = Object.values(IdeId).find(value => basename.includes(value));
  if (known) {
    return known;
  }

  const alias = Object.keys(ALIAS_IDS).find(name => basename.includes(name));
  return alias ? ALIAS_IDS[alias] : null;
}

/** A detected editor's brand mark, else the generic code glyph. */
export function ideIcon(id: string) {
  const canonical = canonicalIdeId(id);
  if (canonical) {
    return IDE_ICONS[canonical];
  }

  const basename = addedBasename(id) ?? "";
  const isConsoleEditor = CONSOLE_EDITOR_NAMES.some(name => basename.includes(name));
  return isConsoleEditor ? CONSOLE_EDITOR_ICON : FALLBACK_ICON;
}

/** The editor's brand-tint key (theme.css `[data-brand]`) - the canonical id.
 *  A full-colour mark (the JetBrains products) simply ignores the tint; its
 *  fills are baked in. Undefined when there's no brand to tint (a console or
 *  unknown editor), which omits the attribute and leaves the text colour. */
export function ideBrand(id: string) {
  return canonicalIdeId(id) ?? undefined;
}
