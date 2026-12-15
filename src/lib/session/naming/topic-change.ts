// Whether a session is due a new name, decided from what the person asked since
// the current one - locally, so finding out costs no Copilot chat.

import type { UserPrompt } from "@/lib/ipc/domains/agent";
import { isRelatedWord, subjectWords } from "@/lib/session/naming/subject-words";
import { z } from "@/lib/zod";

/** A request with fewer subject words than this is a follow-up or an
 *  instruction ("now run it on the server"): too little to be a subject of its
 *  own. */
const MINIMUM_SUBJECT_WORDS = 4;
/** Keeps what a session saves small; the newest words are the ones kept. */
const MAXIMUM_BASIS_WORDS = 300;

/** What the current name stands for: the words of the requests on its topic,
 *  and the log timestamp of the last request looked at. `isUnusable`: the last
 *  chat gave no name, so an unnamed session waits for a new topic too. */
export const NameBasis = z.object({
  words: z.array(z.string()),
  seenAt: z.string(),
  isUnusable: z.boolean().optional()
});

export type NameBasis = z.infer<typeof NameBasis>;

function basisOf({ words, seenAt, isUnusable }: NameBasis) {
  return {
    words: [...new Set(words)].slice(-MAXIMUM_BASIS_WORDS),
    seenAt,
    isUnusable
  };
}

function wordsOf(prompts: readonly UserPrompt[]) {
  return prompts.flatMap(prompt => subjectWords(prompt.text));
}

/** `isDue`: ask for a name now. `basis`: what to keep - once the name arrives
 *  when one is due, right away otherwise. `prompts` is null for an agent whose
 *  requests PADE can't read (none typed into its pane either): it is named once, and again only by hand. */
export function judgeTopic({
  prompts,
  basis,
  label,
  isForced
}: {
  prompts: readonly UserPrompt[] | null;
  basis: NameBasis | undefined;
  label: string | undefined;
  isForced: boolean;
}) {
  const asked = prompts ?? [];
  const seenAt = asked.at(-1)?.askedAt ?? basis?.seenAt ?? "";
  const isAwaitingName = label === undefined && basis?.isUnusable !== true;
  const isUnconditional = isForced || isAwaitingName;
  // A name with no basis (kept from before one was saved) adopts what has
  // been asked so far rather than spending a chat to find one.
  if (isUnconditional || basis === undefined) {
    return {
      isDue: isUnconditional,
      basis: basisOf({
        words: wordsOf(asked),
        seenAt
      })
    };
  }

  const fresh = asked.filter(prompt => prompt.askedAt > basis.seenAt);
  const known = [...basis.words, ...subjectWords(label ?? "")];
  for (const [i, prompt] of fresh.entries()) {
    const words = subjectWords(prompt.text);
    const isNewSubject =
      words.length >= MINIMUM_SUBJECT_WORDS &&
      !words.some(word =>
        known.some(other =>
          isRelatedWord({
            word,
            other
          })
        )
      );
    if (isNewSubject) {
      return {
        isDue: true,
        basis: basisOf({
          words: wordsOf(fresh.slice(i)),
          seenAt
        })
      };
    }

    known.push(...words);
  }

  return {
    isDue: false,
    basis: basisOf({
      words: known,
      seenAt,
      isUnusable: basis.isUnusable
    })
  };
}
