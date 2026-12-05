import { mkdirSync } from "node:fs";

import { buildApplication } from "./build.mjs";
import { BUILD_ENVIRONMENT, CARGO_MANIFEST, OUTPUT_DIRECTORY, run } from "./environment.mjs";
import { buildMsix } from "./msix.mjs";

/** Build the exe and the MSIX for `version` into `release/`. Answers every file
 *  the release attaches. */
export function buildReleaseFiles({ version, tools }) {
  run({
    command: "cargo",
    args: ["build", "--release", "--manifest-path", CARGO_MANIFEST, "-p", "contextmenu-handler"],
    environment: BUILD_ENVIRONMENT
  });
  buildApplication();

  mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
  return buildMsix({
    version,
    tools
  });
}
