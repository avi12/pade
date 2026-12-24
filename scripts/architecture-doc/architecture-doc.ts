// Holds ARCHITECTURE.md to the tree: every file path it names must exist, and
// every frontend module must be named somewhere in it, so the module map can
// never point an agent at a file that moved or hide one that was added.

const FILE_EXTENSIONS = [".ts", ".svelte", ".rs", ".md", ".json", ".mjs", ".css", ".ps1", ".toml"];
const NOT_A_REPOSITORY_PATH = ["~", "://", "*", "<", ">"];
const ALIAS_PREFIX = "@/";
const SOURCE_PREFIX = "src/";
const BACKTICKED = /`([^`\s]+)`/g;
const BRACE_GROUP = /^(.*)\{([^}]*)\}(.*)$/;
const MINIMUM_SUFFIX_SEGMENTS = 2;
const MODULE_ROOT = "src/";
const MODULE_EXTENSIONS = [".ts", ".svelte"];
const UNMAPPED_MODULE_PARTS = [".test.ts", ".d.ts", "src/lib/icons/"];

/** Paths the doc names in another repository, which this tree cannot hold. */
const EXTERNAL_PATHS = new Set(["shared/src/node/pade/bridge-protocol.ts"]);

function expandBraces(token: string) {
  let expanded = [token];
  let isExpanding = true;
  while (isExpanding) {
    isExpanding = false;
    const next: string[] = [];
    for (const one of expanded) {
      const match = BRACE_GROUP.exec(one);
      if (!match) {
        next.push(one);
        continue;
      }

      isExpanding = true;
      const [, head, choices, tail] = match;
      next.push(...choices.split(",").map(choice => `${head}${choice}${tail}`));
    }

    expanded = next;
  }

  return expanded;
}

function filePathsIn(line: string) {
  return Array.from(line.matchAll(BACKTICKED), ([, token]) => token)
    .map(token => (token.startsWith(ALIAS_PREFIX) ? `${SOURCE_PREFIX}${token.slice(ALIAS_PREFIX.length)}` : token))
    .flatMap(expandBraces)
    .filter(isFilePath);
}

function isFilePath(token: string) {
  const hasFolder = token.includes("/");
  const hasFileExtension = FILE_EXTENSIONS.some(extension => token.endsWith(extension));
  const isElsewhere = NOT_A_REPOSITORY_PATH.some(part => token.includes(part)) || EXTERNAL_PATHS.has(token);
  return hasFolder && hasFileExtension && !isElsewhere;
}

function isInTree({ path, files }: { path: string; files: readonly string[] }) {
  return files.some(file => file === path || file.endsWith(`/${path}`));
}

/** Each backticked file path in the doc that no file in the tree ends with, as "line: path". */
export function unresolvedPaths({ doc, files }: { doc: string; files: readonly string[] }) {
  const unresolved: string[] = [];
  for (const [iLine, line] of doc.split("\n").entries()) {
    for (const path of filePathsIn(line)) {
      const isMissing = !isInTree({
        path,
        files
      });
      if (isMissing) {
        unresolved.push(`${iLine + 1}: ${path}`);
      }
    }
  }

  return unresolved;
}

function isMappedModule(path: string) {
  const isModule = path.startsWith(MODULE_ROOT) && MODULE_EXTENSIONS.some(extension => path.endsWith(extension));
  const isUnmapped = UNMAPPED_MODULE_PARTS.some(part => path.includes(part));
  return isModule && !isUnmapped;
}

function withoutExtension(name: string) {
  for (const extension of MODULE_EXTENSIONS) {
    if (name.endsWith(extension)) {
      return name.slice(0, -extension.length);
    }
  }

  return name;
}

function isNamed({ doc, path }: { doc: string; path: string }) {
  const segments = path.split("/");
  const baseName = segments.at(-1) ?? path;
  const isBacktickedByName = doc.includes(`\`${baseName}\``) || doc.includes(`\`${withoutExtension(baseName)}\``);
  if (isBacktickedByName) {
    return true;
  }

  for (let i = 0; i <= segments.length - MINIMUM_SUFFIX_SEGMENTS; i++) {
    const suffix = segments.slice(i).join("/");
    if (doc.includes(suffix) || doc.includes(withoutExtension(suffix))) {
      return true;
    }
  }

  return false;
}

/** Each frontend module the doc never names, by a path of two or more segments or its backticked file or module name. */
export function unnamedModules({ doc, files }: { doc: string; files: readonly string[] }) {
  return files.filter(isMappedModule).filter(
    path =>
      !isNamed({
        doc,
        path
      })
  );
}
