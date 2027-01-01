// Hands PADE what Claude Code's `/buddy` pet says. The pet's own cell beside the
// prompt carries its speech as `line` while the bubble is up; each change is
// written to `<PADE_BUDDY_SPEECH>/<PADE_CONVERSATION_ID>.json`, which PADE watches.
// A plugin module imports no packages, so `build.rs` bundles this file, zod and
// all, into the `hooks/register.js` PADE installs.
import type { Register, RenderElement } from "claude-code";

import { z } from "@/lib/zod";
import { NonEmptyText } from "@/lib/zod-guard";

const BUDDY_PLUGIN = "cc-plugin-buddy";
/** The pet's prop that holds its speech while the bubble is up. */
const SPEECH_PROP = "line";

/** The data the pet hands its bubble's `Client` while it speaks. */
const PetSpeech = z.looseObject({
  [SPEECH_PROP]: z.string()
});
/** The pet's `Client` element while it speaks: its data under `props.props`. */
const SpeakingElement = z.looseObject({
  props: z.looseObject({
    props: PetSpeech
  })
});
/** Any drawn element that holds others. */
const ParentElement = z.looseObject({
  children: z.unknown()
});
/** One drawn element: the engine checks its props as it draws the tree. */
const DrawnElement = z.looseObject({
  type: NonEmptyText,
  props: z.looseObject({})
});
/** A tree the engine draws, rebuilt here with the pet left silent. */
const RenderTree = z.custom<RenderElement>(value => DrawnElement.safeParse(value).success);
/** The speech file PADE reads: the pet's line, or null while it says nothing. */
const SpeechFile = z.object({
  [SPEECH_PROP]: z.string().nullable()
});

/** One node of a drawn tree, reached as child `index` of the node before it. */
interface Step {
  readonly node: unknown;
  readonly index: number;
}

let written: string | null | undefined;

/** A node's children: an array's items, or an element's `children` as one. */
function childrenOf(node: unknown) {
  if (Array.isArray(node)) {
    return node;
  }

  const parent = ParentElement.safeParse(node);
  return parent.success ? [parent.data.children] : [];
}

/** The steps from the tree down to the pet's speaking element, or null while
 *  it says nothing. */
function pathToSpeech(tree: unknown) {
  const pending: (readonly Step[])[] = [
    [
      {
        node: tree,
        index: 0
      }
    ]
  ];
  for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
    const node = path.at(-1)?.node;
    if (SpeakingElement.safeParse(node).success) {
      return path;
    }

    for (const [index, child] of childrenOf(node).entries()) {
      pending.push([
        ...path,
        {
          node: child,
          index
        }
      ]);
    }
  }

  return null;
}

/** `node` with its child `index` (see `childrenOf`) replaced by `child`. */
function withChild({ node, index, child }: Step & { readonly child: unknown }) {
  if (Array.isArray(node)) {
    return node.with(index, child);
  }

  return {
    ...ParentElement.parse(node),
    children: child
  };
}

/** `node` without its child `index`: the bubble is an element of its own, so
 *  taking only its words out would leave an empty frame beside the pet. */
function withoutChild({ node, index }: Step) {
  if (Array.isArray(node)) {
    return node.toSpliced(index, 1);
  }

  return {
    ...ParentElement.parse(node),
    children: []
  };
}

/** The tree without the pet's bubble: PADE draws its speech above it, so
 *  Claude no longer paints the bubble over the chat. Only the path down to the
 *  bubble is copied; the rest is the tree as drawn. */
function withoutSpeech(path: readonly Step[]) {
  const speaking = path.at(-1);
  const holder = path.at(-2);
  if (speaking === undefined || holder === undefined) {
    return null;
  }

  let rebuilt: unknown = withoutChild({
    node: holder.node,
    index: speaking.index
  });
  for (let i = path.length - 2; i > 0; i--) {
    rebuilt = withChild({
      node: path.at(i - 1)?.node,
      index: path.at(i)?.index ?? 0,
      child: rebuilt
    });
  }

  // The first step is the tree itself, so what is left is the tree rebuilt.
  return rebuilt;
}

export function register(on: Parameters<Register>[0]) {
  // A BesidePrompt hook hears only its own plugin's cell unless it names one:
  // naming the pet's is what hands it the pet's drawing through `next`.
  const petCell = {
    component: "BesidePrompt",
    plugin: BUDDY_PLUGIN
  } as const;
  on("ui.render", petCell, async ($, event, next) => {
    const tree = await next(event);
    const directory = NonEmptyText.safeParse(await $.env.get("PADE_BUDDY_SPEECH"));
    const conversation = NonEmptyText.safeParse(await $.env.get("PADE_CONVERSATION_ID"));
    const isWatched = directory.success && conversation.success;
    if (!isWatched) {
      return tree;
    }

    const path = pathToSpeech(tree);
    const line = path === null ? null : SpeakingElement.parse(path.at(-1)?.node).props.props[SPEECH_PROP];
    if (line !== written) {
      written = line;
      const speech = SpeechFile.parse({
        [SPEECH_PROP]: line
      });
      await $.fs.write(`${directory.data}/${conversation.data}.json`, JSON.stringify(speech));
    }

    if (path === null) {
      return tree;
    }

    const silent = RenderTree.safeParse(withoutSpeech(path));
    return silent.success ? silent.data : tree;
  });
}
