// The folders opened in an editor, kept across relaunches: the editor stays
// open when PADE quits, so the next launch has to offer it a session again.

import { readStoredJson, writeStoredJson } from "@/lib/util/data/stored-json";
import { normalizePath } from "@/lib/util/paths";
import { z } from "@/lib/zod";
import { NonEmptyText } from "@/lib/zod-guard";

const STORAGE_KEY = "pade.ide-folders";
const MAXIMUM_FOLDERS = 50;
const StoredFolders = z.array(NonEmptyText);

/** The folders as the editor was given them, the latest opened last. */
export function loadOpenedFolders() {
  return (
    readStoredJson({
      key: STORAGE_KEY,
      schema: StoredFolders
    }) ?? []
  );
}

/** Reads what is stored again first: every window writes the one list. */
export function rememberOpenedFolder(folder: string) {
  const key = normalizePath(folder);
  const others = loadOpenedFolders().filter(opened => normalizePath(opened) !== key);
  writeStoredJson({
    key: STORAGE_KEY,
    value: [...others, folder].slice(-MAXIMUM_FOLDERS)
  });
}
