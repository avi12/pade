// Holding cargo's own build-dir locks while deleting. A running build makes the
// hold fail, and a build that starts meanwhile waits for it, as it would for
// another cargo. Node can't lock files, so a Windows PowerShell child holds
// them and lets go when its input closes - which also happens if this dies.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const LOCK_FILES = [".cargo-lock", ".cargo-build-lock", ".cargo-artifact-lock"];
const LOCK_FILES_VARIABLE = "PADE_LOCK_FILES";
const LIST_SEPARATOR = "|";
const HELD = "held";

const HOLDER_SCRIPT = `
$ErrorActionPreference = 'Stop'
$streams = foreach ($path in $env:${LOCK_FILES_VARIABLE}.Split('${LIST_SEPARATOR}')) {
  $stream = [IO.File]::Open($path, 'Open', 'ReadWrite', 'ReadWrite')
  $stream.Lock(0, [long]::MaxValue)
  $stream
}
[Console]::Out.WriteLine('${HELD}')
$null = [Console]::In.ReadLine()
`;

/** The lock on one profile dir: `isHeld` is false while cargo is using it. */
export async function holdCargoLocks(profile) {
  const lockFiles = LOCK_FILES.map(name => join(profile, name)).filter(path => existsSync(path));
  if (lockFiles.length === 0) {
    return {
      isHeld: true,
      async release() {}
    };
  }

  const holder = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", HOLDER_SCRIPT], {
    env: {
      ...process.env,
      [LOCK_FILES_VARIABLE]: lockFiles.join(LIST_SEPARATOR)
    },
    stdio: ["pipe", "pipe", "ignore"]
  });
  const closed = once(holder, "close");
  const lines = createInterface({ input: holder.stdout });
  const answer = await Promise.race([once(lines, "line"), closed]);
  return {
    isHeld: answer[0] === HELD,
    async release() {
      holder.stdin.end();
      await closed;
    }
  };
}
