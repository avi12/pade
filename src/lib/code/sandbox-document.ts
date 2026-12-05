// The self-contained HTML documents a sandboxed Preview iframe shows through its
// `srcdoc` - a rendered markdown fragment, or untrusted repository HTML - each
// stamped with a locked-down Content-Security-Policy so, exactly like PowerToys'
// locked-down WebView2, no script runs and no external request is made. The
// markdown fragment itself is produced by `renderMarkdown` (see `markdown`); this
// module owns only the document scaffolding, the vendored stylesheet and the CSP.

import { renderMarkdown } from "@/lib/code/markdown";

/** The vendored, GitHub-flavoured stylesheet the Preview iframe wears - modelled
 *  on PowerToys' bundled markdown CSS, retuned to PADE's M3 palette and made
 *  theme-aware with `prefers-color-scheme` (the srcdoc is an isolated document
 *  and can't read the parent app's tokens, so the colours are declared here). */
const MARKDOWN_STYLE = `
  :root {
    color-scheme: light dark;
    --md-surface: #fdfcff;
    --md-on-surface: #1a1c1e;
    --md-muted: #43474e;
    --md-code-surface: #f1f2f6;
    --md-border: #c3c6cf;
    --md-primary: #2b6bd6;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --md-surface: #1a1c1e;
      --md-on-surface: #e3e2e6;
      --md-muted: #c3c6cf;
      --md-code-surface: #26282b;
      --md-border: #43474e;
      --md-primary: #a9c7ff;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 20px;
    background: var(--md-surface);
    color: var(--md-on-surface);
    font-family: "Google Sans", Roboto, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 14px;
    line-height: 1.6;
    overflow-wrap: anywhere;
  }
  h1, h2, h3, h4, h5, h6 { margin: 24px 0 16px; font-weight: 600; line-height: 1.25; }
  h1, h2 { padding-bottom: 0.3em; border-bottom: 1px solid var(--md-border); }
  h1 { font-size: 1.7em; }
  h2 { font-size: 1.4em; }
  h3 { font-size: 1.2em; }
  h4 { font-size: 1em; }
  h5 { font-size: 0.9em; }
  h6 { font-size: 0.85em; color: var(--md-muted); }
  :first-child { margin-top: 0; }
  a { color: var(--md-primary); text-decoration: none; }
  a:hover { text-decoration: underline; }
  p { margin: 0 0 16px; }
  strong { font-weight: 600; }
  code {
    padding: 0.2em 0.4em;
    border-radius: 6px;
    background: var(--md-code-surface);
    font-family: "Roboto Mono", ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 0.9em;
  }
  pre {
    margin: 0 0 16px;
    padding: 14px 16px;
    border-radius: 12px;
    background: var(--md-code-surface);
    overflow-x: auto;
  }
  pre code { padding: 0; border-radius: 0; background: none; font-size: 0.85em; }
  blockquote {
    margin: 0 0 16px;
    padding: 0 1em;
    border-inline-start: 3px solid var(--md-border);
    color: var(--md-muted);
  }
  ul, ol { margin: 0 0 16px; padding-inline-start: 1.6em; }
  li { margin: 4px 0; }
  hr { margin: 24px 0; border: 0; border-top: 1px solid var(--md-border); }
  img { max-width: 100%; height: auto; border-radius: 8px; }
  table { margin: 0 0 16px; border-collapse: collapse; overflow: auto; display: block; }
  th, td { padding: 6px 13px; border: 1px solid var(--md-border); }
  th { font-weight: 600; background: var(--md-code-surface); }
`;

/** The Preview iframe's CSP for rendered markdown: inline styles and `data:`
 *  images and fonts only. */
const MARKDOWN_CONTENT_SECURITY_POLICY = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";

/** The CSP for untrusted repository HTML: no network, script, frame, form, or
 *  object load at all. */
const SANDBOXED_HTML_CONTENT_SECURITY_POLICY =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'";

/** A self-contained HTML document for an iframe's `srcdoc`, stamped with
 *  `contentSecurityPolicy` before anything else in its head. */
function htmlDocument({
  contentSecurityPolicy,
  head = "",
  body
}: {
  contentSecurityPolicy: string;
  head?: string;
  body: string;
}) {
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy}">` +
    `${head}</head><body>${body}</body></html>`
  );
}

/** Wrap a rendered markdown fragment in a self-contained HTML document for the
 *  Preview iframe's `srcdoc`. Everything is inlined (the strict CSP forbids
 *  external refs), and the CSP `<meta>` - the belt to the sandbox's braces -
 *  refuses every request except inline styles and `data:` images, so no script
 *  runs and no external image or font loads (PowerToys' locked-down WebView2,
 *  in a `<meta>`). */
export function markdownDocument(source: string) {
  return htmlDocument({
    contentSecurityPolicy: MARKDOWN_CONTENT_SECURITY_POLICY,
    head: `<style>${MARKDOWN_STYLE}</style>`,
    body: renderMarkdown(source)
  });
}

/** Wrap untrusted repository HTML with a policy that prevents every network,
 * script, frame, form, and object load. The iframe sandbox separately prevents
 * top-level navigation and access to the application origin. */
export function sandboxedHtmlDocument(source: string) {
  return htmlDocument({
    contentSecurityPolicy: SANDBOXED_HTML_CONTENT_SECURITY_POLICY,
    body: source
  });
}
