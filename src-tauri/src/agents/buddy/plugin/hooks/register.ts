// Hands PADE what Claude Code's `/buddy` pet says. The pet's own cell beside the
// prompt carries its speech as `line` while the bubble is up; each change is
// written to `<PADE_BUDDY_SPEECH>/<PADE_CONVERSATION_ID>.json`, which PADE watches.
import type { Register } from "claude-code";

const BUDDY_PLUGIN = "cc-plugin-buddy";
const UNWRITTEN = Symbol("unwritten");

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

export function register(on: Parameters<Register>[0]) {
  on("ui.render", { component: "BesidePrompt" }, async ($, event, next) => {
    const tree = await next(event);
    const line = lineIn(tree);
    if (line === written) {
      return tree;
    }

    const directory = await $.env.get("PADE_BUDDY_SPEECH");
    const conversation = await $.env.get("PADE_CONVERSATION_ID");
    if (directory && conversation) {
      written = line;
      await $.fs.write(`${directory}/${conversation}.json`, JSON.stringify({ line }));
    }

    return tree;
  });
}
