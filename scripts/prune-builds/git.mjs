import { execFileSync } from "node:child_process";

const OUTPUT_LIMIT = 64 * 1024 * 1024;

/** A git command's output in `directory`; `input` is fed to it. */
export function git({ directory, args, input }) {
  return execFileSync("git", ["-C", directory, "--no-optional-locks", ...args], {
    encoding: "utf8",
    input,
    maxBuffer: OUTPUT_LIMIT,
    stdio: ["pipe", "pipe", "pipe"]
  });
}

export function lines(text) {
  return text.split("\n").filter(Boolean);
}
