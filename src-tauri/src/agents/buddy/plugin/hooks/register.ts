// Hands PADE what Claude Code's `/buddy` pet says. The pet's own cell beside the
// prompt carries its speech as `line` while the bubble is up; each change is
// written to `<PADE_BUDDY_SPEECH>/<PADE_CONVERSATION_ID>.json`, which PADE watches.
import type { Register } from "claude-code";

const BUDDY_PLUGIN = "cc-plugin-buddy";
const UNWRITTEN = Symbol("unwritten");
/** The pet's prop that holds its speech while the bubble is up. */
const SPEECH_PROP = "line";

let written: string | null | typeof UNWRITTEN = UNWRITTEN;

/** The pet's speech in one drawn element's props, or null. */
function speechOf(props: unknown) {
  const isObject = typeof props === "object" && props !== null;
  if (!isObject) {
    return null;
  }

  const hasClient = "client" in props && "props" in props;
  if (!hasClient) {
    return null;
  }

  const { client, props: sent } = props;
  const isClient = typeof client === "object" && client !== null && "plugin" in client;
  if (!isClient) {
    return null;
  }

  const isPet = client.plugin === BUDDY_PLUGIN;
  const isSent = typeof sent === "object" && sent !== null && "line" in sent;
  if (!isPet || !isSent) {
    return null;
  }

  const isSpeaking = typeof sent.line === "string";
  return isSpeaking ? sent.line : null;
}

/** The pet's speech anywhere in a drawn tree, or null while it says nothing. */
function lineIn(tree: unknown) {
  const pending: unknown[] = [tree];
  while (pending.length > 0) {
    const node = pending.pop();
    if (Array.isArray(node)) {
      pending.push(...node);
      continue;
    }

    const isObject = typeof node === "object" && node !== null;
    if (!isObject) {
      continue;
    }

    const line = "props" in node ? speechOf(node.props) : null;
    if (line !== null) {
      return line;
    }

    if ("children" in node) {
      pending.push(node.children);
    }
  }

  return null;
}

/** A drawn element's props with the pet's speech taken out, or the same props
 *  when they carry none. */
function silenced(props: unknown) {
  if (speechOf(props) === null) {
    return props;
  }

  const isObject = typeof props === "object" && props !== null && "props" in props;
  if (!isObject) {
    return props;
  }

  const { props: sent } = props;
  const isSent = typeof sent === "object" && sent !== null;
  if (!isSent) {
    return props;
  }

  return {
    ...props,
    props: Object.fromEntries(Object.entries(sent).filter(([key]) => key !== SPEECH_PROP))
  };
}

/** An element that holds others. */
interface Parent {
  readonly children: unknown;
}

/** One step down from a parent: the child at `index` of its children, or its
 *  only child while `index` is null. */
interface Step {
  readonly parent: Parent;
  readonly index: number | null;
}

/** Each child of a parent, with the step that reaches it. */
function stepsInto(parent: Parent) {
  const { children } = parent;
  if (Array.isArray(children)) {
    return children.map((node, index) => ({
      node,
      trail: [
        {
          parent,
          index
        }
      ]
    }));
  }

  return [
    {
      node: children,
      trail: [
        {
          parent,
          index: null
        }
      ]
    }
  ];
}

/** The tree with the pet left silent: PADE draws its speech above it, so
 *  Claude no longer paints the bubble over the chat. Only the path down to the
 *  pet's element is copied; the rest is the tree as drawn. */
function withoutSpeech(tree: unknown) {
  const root: Parent = {
    children: tree
  };
  const pending: {
    node: unknown;
    trail: readonly Step[];
  }[] = [];
  pending.push(...stepsInto(root));
  while (pending.length > 0) {
    const visit = pending.pop();
    const node = visit?.node;
    const isObject = typeof node === "object" && node !== null;
    if (visit === undefined || !isObject) {
      continue;
    }

    const isPet = "props" in node && speechOf(node.props) !== null;
    if (isPet) {
      let rebuilt: unknown = {
        ...node,
        props: silenced(node.props)
      };
      for (const { parent, index } of visit.trail.toReversed()) {
        const { children } = parent;
        const isListed = index !== null && Array.isArray(children);
        const replaced = isListed ? children.with(index, rebuilt) : rebuilt;
        const isRoot = parent === root;
        rebuilt = isRoot
          ? replaced
          : {
              ...parent,
              children: replaced
            };
      }

      return rebuilt;
    }

    if ("children" in node) {
      pending.push(
        ...stepsInto(node).map(next => ({
          node: next.node,
          trail: [...visit.trail, ...next.trail]
        }))
      );
    }
  }

  return tree;
}

export function register(on: Parameters<Register>[0]) {
  on("ui.render", { component: "BesidePrompt" }, async ($, event, next) => {
    const tree = await next(event);
    const line = lineIn(tree);
    const directory = await $.env.get("PADE_BUDDY_SPEECH");
    const conversation = await $.env.get("PADE_CONVERSATION_ID");
    const isWatched = Boolean(directory && conversation);
    if (!isWatched) {
      return tree;
    }

    if (line !== written) {
      written = line;
      await $.fs.write(`${directory}/${conversation}.json`, JSON.stringify({ line }));
    }

    return line === null ? tree : withoutSpeech(tree);
  });
}
