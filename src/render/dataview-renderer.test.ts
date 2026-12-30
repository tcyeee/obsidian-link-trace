import { describe, it, expect } from "vitest";
import { protectPluginCodeBlocks } from "./fences";

describe("protectPluginCodeBlocks", () => {
  const query = 'TABLE file.mtime AS "Modified"\nFROM #project\nSORT file.mtime DESC';
  const note = `# Title\n\nSome text.\n\n\`\`\`dataview\n${query}\n\`\`\`\n\nMore text.`;

  it("replaces the code block with a placeholder div carrying the query, round-trippable via base64", () => {
    const out = protectPluginCodeBlocks(note);
    expect(out).not.toContain("```dataview");
    const m = out.match(/data-dataview-query="([^"]+)"/);
    expect(m).not.toBeNull();
    expect(Buffer.from(m![1], "base64").toString("utf-8")).toBe(query);
  });

  it("finds every dataview block in a note", () => {
    const two = "```dataview\nLIST\n```\n\ntext\n\n```dataview\nTASK\n```\n";
    const out = protectPluginCodeBlocks(two);
    const matches = Array.from(out.matchAll(/data-dataview-query="([^"]+)"/g));
    expect(matches.map((m) => Buffer.from(m[1], "base64").toString("utf-8"))).toEqual([
      "LIST",
      "TASK",
    ]);
  });

  it("leaves an unrelated fenced code block untouched", () => {
    const md = "```js\nconsole.log('dataview');\n```";
    expect(protectPluginCodeBlocks(md)).toBe(md);
  });

  it("keeps an unclosed query inert", () => {
    const md = "```dataview\nLIST\n";
    expect(protectPluginCodeBlocks(md)).toBe("```export-raw-dataview\nLIST\n");
  });

  it("displays dataviewjs blocks as plain code without executing them", () => {
    const md = "```dataviewjs\ndv.list(dv.pages());\n```";
    expect(protectPluginCodeBlocks(md)).toBe(md.replace("dataviewjs", "export-raw-dataviewjs"));
  });
});

it("removes nested quote markers from Dataview queries but preserves the callout", () => {
  const md = "> [!tip]\n> > ~~~dataview\n> > LIST\n> > FROM #项目\n> > ~~~\n> after";
  const out = protectPluginCodeBlocks(md);
  const encoded = out.match(/> > <div data-dataview-query="([^"]+)"/)![1];
  expect(Buffer.from(encoded, "base64").toString("utf-8")).toBe("LIST\nFROM #项目");
  expect(out).toContain("> after");
});
