import MarkdownIt, { type Token } from "markdown-it/browser";

// Use only block parsing. It tracks list indentation, quote depth and literal
// examples inside longer fences, and returns bodies without container markers.
const markdown = new MarkdownIt("commonmark");
const pluginLanguages = new Set([
  "imgs", "base", "dataview", "dataviewjs", "tasks", "chart", "ad", "ad-note", "ad-tip", "ad-warning", "ad-danger",
]);
export const PLUGIN_LANG_PREFIX = "export-raw-";

function* fences(content: string, lines = content.split("\n")) {
  if (!/`{3}|~{3}/.test(content)) return;
  const tokens: Token[] = [];
  markdown.block.parse(content.replace(/\r\n/g, "\n"), markdown, {}, tokens);
  for (const token of tokens) {
    if (token.type !== "fence" || !token.map) continue;
    const [start, end] = token.map;
    const language = token.info.trim().split(/\s+/, 1)[0].toLowerCase();
    const opening = lines[start];
    const prefix = opening.slice(0, opening.indexOf(token.markup));
    // CommonMark also emits a fence token at EOF without a closing marker.
    // Never execute a partial query.
    const close = lines[end - 1].match(/^([> \t]*)(`{3,}|~{3,})\s*$/);
    const closed = end > start + 1 && close?.[2].startsWith(token.markup);
    yield {
      start, end, opening, language, prefix, closed,
      continuation: close?.[1] ?? "",
      body: token.content.replace(/\n$/, ""),
    };
  }
}

/** Sub-page discovery must see the same Base queries as the HTML renderer. */
export function* inlineBaseBlocks(content: string) {
  for (const block of fences(content)) {
    if (block.closed && block.language === "base") yield block.body;
  }
}

/** Preserve the enclosing Markdown containers when replacing a plugin fence. */
export function protectPluginCodeBlocks(content: string): string {
  const lines = content.split("\n");
  const result: string[] = [];
  let cursor = 0;
  for (const { start, end, opening, language, prefix, closed, continuation, body } of fences(content, lines)) {
    if (!pluginLanguages.has(language)) continue;
    while (cursor < start) result.push(lines[cursor++]);
    if (closed && (language === "base" || language === "dataview")) {
      const attr = language === "base"
        ? `data-base-inline="${encodeURIComponent(body)}"`
        : `data-dataview-query="${Buffer.from(body, "utf-8").toString("base64")}"`;
      // A blank line terminates the HTML block without ending its callout.
      result.push(`${prefix}<div ${attr}></div>`, continuation);
      cursor = end;
    } else {
      result.push(opening.replace(/(`{3,}|~{3,})[ \t]*/, `$&${PLUGIN_LANG_PREFIX}`));
      cursor = start + 1;
    }
  }
  return cursor ? result.concat(lines.slice(cursor)).join("\n") : content;
}
