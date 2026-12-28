// Best-effort detection of a known task's command inside an agent's terminal
// output - the signal that lets the Tasks panel reflect a task the agent started
// as "running" (see stores/taskRuns). This must be evidence of an execution, not
// merely an agent mentioning a command in its summary. The PTY carries ANSI colour
// codes and agents render tool calls as `PowerShell(command)` / `Bash(command)`,
// while a visible shell invocation begins at a prompt. Strip ANSI, then recognise
// only those two concrete forms.

import { stripAnsi } from "@/lib/terminal/output/ansi";
import { isPathInside, normalizePath } from "@/lib/util/paths";

const TOOL_NAMES = "Bash|PowerShell|Shell|Terminal";
const REGEX_SPECIAL_CHARACTER = /[.*+?^${}()|[\]\\]/g;

/** An agent's tool-call rendering - `Bash(<command>)` / `PowerShell(<command>)` -
 *  capturing the parentheses' contents. */
const TOOL_CALL = new RegExp(`(?:^|\\s)(?:${TOOL_NAMES})\\(([^)]*)\\)`);

/** A visible shell invocation: a prompt, then whatever was typed after it. */
const PROMPT_LINE = /^[$#%❯>]\s*(.*)$/;

/** Where one command of a chain ends and the next begins. */
const CHAIN_SEPARATOR = /&&|\|\||[;|]/;
/** A command that moves the shell to another directory before the next one. */
const DIRECTORY_CHANGE = /^(?:cd|pushd|Set-Location|sl)\s/i;
/** A token that names a path in full: a drive (`C:\`), a POSIX path of a
 *  folder or more (`/c/…`, `/home/…` - never a `/p:Release` switch), or the
 *  home folder (`~/`). A relative path stays in the directory the command runs
 *  in, so it never points elsewhere. */
const ABSOLUTE_PATH = /^(?:[a-z]:[\\/]|\/[^/:\s]+\/|~[\\/])/i;
/** A redirection and its target (`> /dev/null`, `2>&1`): where output goes,
 *  not what the command works on. */
const REDIRECTION = /\d*[<>]+&?\s*\S+/g;
/** A Git Bash drive prefix, `/c/`, as Windows spells it, `c:/`. */
const GIT_BASH_DRIVE = /^\/([a-z])\//i;
/** What separates a command's words, and a flag from its value (`--path=…`). */
const TOKEN_SEPARATOR = /[\s=]+/;
const QUOTES = /^["']+|["']+$/g;

function escapeRegExp(value: string) {
  return value.replaceAll(REGEX_SPECIAL_CHARACTER, "\\$&");
}

/** Whether `command` appears as a whole shell token run inside `text` - bounded on
 *  both sides by a command separator (start/end, whitespace, `;`, `&`, `|`, a
 *  paren, or a redirect). This is what lets `pnpm dev` match inside the way an
 *  agent actually runs it - `cd app && pnpm dev 2>&1` - while never matching a
 *  prefix of a longer command like `pnpm dev:prod`. */
function containsCommand({ text, command }: { text: string; command: string }) {
  const bounded = new RegExp(`(?:^|[\\s;&|(])${escapeRegExp(command)}(?=$|[\\s;&|)<>])`);
  return bounded.test(text);
}

/** Whether `path` names `directory`, a folder inside it or one it sits in - a
 *  path a run of the directory's own task can name. */
function isRelatedPath({ path, directory }: { path: string; directory: string }) {
  const spelled = path.replace(GIT_BASH_DRIVE, "$1:/");
  return (
    normalizePath(spelled) === normalizePath(directory) ||
    isPathInside({
      path: spelled,
      root: directory
    }) ||
    isPathInside({
      path: directory,
      root: spelled
    })
  );
}

/** Whether the run of `command` inside `text` works on another folder than
 *  `directory`: its own words, or a `cd` before it, name a full path that is
 *  neither the directory, in it, nor around it. A `cargo build --manifest-path
 *  ~/elsewhere/Cargo.toml` builds another project, whatever its first words. */
function isRunElsewhere({ text, command, directory }: { text: string; command: string; directory: string }) {
  const segments = text.split(CHAIN_SEPARATOR).map(segment => segment.trim());
  const iRun = segments.findIndex(segment =>
    containsCommand({
      text: segment,
      command
    })
  );
  const placing = segments.slice(0, Math.max(0, iRun)).filter(segment => DIRECTORY_CHANGE.test(segment));
  const words = [...placing, segments[iRun] ?? ""].flatMap(segment =>
    segment.replaceAll(REDIRECTION, " ").split(TOKEN_SEPARATOR)
  );
  return words
    .map(word => word.replaceAll(QUOTES, ""))
    .some(
      word =>
        ABSOLUTE_PATH.test(word) &&
        !isRelatedPath({
          path: word,
          directory
        })
    );
}

/** Whether `line` proves that `command` was invoked: a shell-prompt line or an
 *  agent tool-call rendering. Plain prose such as "verified with pnpm lint" is
 *  intentionally not enough to set a task's running state. Agents wrap the real
 *  command with a `cd … &&` prefix, env assignments, arguments and redirects, so
 *  the command is matched as a bounded token WITHIN the invocation rather than as
 *  its entire text. Given the task's `directory`, a run that names a full path
 *  unrelated to it is another project's, not this task's. */
export function isTaskInvocation({ line, command, directory }: { line: string; command: string; directory?: string }) {
  const clean = stripAnsi(line).trim();
  const invocations = [TOOL_CALL.exec(clean)?.[1], PROMPT_LINE.exec(clean)?.[1]];
  return invocations.some(
    text =>
      text !== undefined &&
      containsCommand({
        text,
        command
      }) &&
      (directory === undefined ||
        !isRunElsewhere({
          text,
          command,
          directory
        }))
  );
}
