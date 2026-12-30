import { describe, it, expect, vi } from "vitest";
import type { Vault } from "obsidian";
import { extractSubpathContent, prepareBookmarkIcons } from "./renderer";
import { protectPluginCodeBlocks, inlineBaseBlocks } from "./fences";
import { parseImgsBlock } from "./imgs-renderer";

describe("Image Cluster galleries", () => {
  it("protects imgs fences without changing the surrounding callout or its contents", () => {
    const md = [
      "> [!success] Screenshots",
      "> ```imgs",
      "> ![[assets/example.png|440]]",
      "> ```",
    ].join("\r\n");
    expect(protectPluginCodeBlocks(md)).toBe(md.replace("```imgs", "```export-raw-imgs"));
  });

  it("preserves nested quote markers and leaves ordinary code alone", () => {
    const md = "> > ```` imgs\n> > ````\n> ```js\n> ```\n    ```imgs";
    expect(protectPluginCodeBlocks(md)).toBe(md.replace(" imgs", " export-raw-imgs"));
  });

  it("resolves wiki embed paths alongside Markdown images and bare paths", () => {
    const raw = [
      "size=150&shadow=true&border=false;;",
      "![[assets/example.png|440]]",
      "![[/assets/two words.png]]",
      "![[clip.mp4|Preview]]",
      "![440](/assets/example.webp)",
      "/assets/plain.jpg",
    ].join("\n");
    expect(parseImgsBlock(raw)).toEqual({
      config: { border: false, shadow: true },
      paths: ["assets/example.png", "assets/two words.png", "clip.mp4", "assets/example.webp", "assets/plain.jpg"],
    });
  });
});

describe("bookmark icons", () => {
  const path = ".custom/plugins/better-link-display/favicon-cache/logos-lg/example.org.png";
  const resource = (file: string) => `app://vault/My%20Notes/${file}?123`;
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer;

  async function render(src: string, readBinary = vi.fn().mockResolvedValue(png), srcset = src) {
    const vault = { configDir: ".custom", adapter: { getResourcePath: resource, readBinary } } as unknown as Vault;
    const image = {
      src, srcset, classList: { add: vi.fn() },
      getAttribute(key: "src" | "srcset") { return this[key]; },
      removeAttribute(key: "src" | "srcset") { delete this[key]; },
    };
    const el = { querySelectorAll: (selector: string) => selector.includes("app-tile") ? [image] : [] };
    await prepareBookmarkIcons(vault, el as unknown as HTMLElement);
    return { image, readBinary };
  }

  it("inlines only a verified PNG from the configured vault's cache", async () => {
    const { image, readBinary } = await render(resource(path).replace("?123", "?456"));
    expect(readBinary).toHaveBeenCalledExactlyOnceWith(path);
    expect(image.src).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(image.srcset).toBeUndefined();
  });

  it("rejects unrelated app resources without reading their contents", async () => {
    for (const src of [resource("private.png"), resource(path).replace("vault", "other"),
      resource(path.replace("example.org", "..%2Fprivate")), "app://[invalid"]) {
      const { image, readBinary } = await render(src);
      expect(readBinary).not.toHaveBeenCalled();
      expect(image.src).toBeUndefined();
      expect(image.srcset).toBeUndefined();
    }
  });

  it("drops local paths on read errors and invalid PNGs, preserving exported images", async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error("missing")).mockResolvedValueOnce(new ArrayBuffer(0));
    expect((await render(resource(path), read)).image.src).toBeUndefined();
    expect((await render(resource(path), read)).image.src).toBeUndefined();
    const { image } = await render("images/icon.png", read, resource(path));
    expect(image.src).toBe("images/icon.png");
    expect(image.srcset).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(2);
  });
});

// A small note whose offsets we compute directly so the cache entries are honest.
const raw = [
  "# Title",                 // 0
  "",
  "intro",
  "",
  "## 9. 表格 Tables",        // heading we embed
  "",
  "| a | b |",
  "| - | - |",
  "",
  "### sub",                 // deeper heading — part of section 9
  "deep",
  "",
  "## 10. Next",             // ends section 9
  "after",
  "",
  "a block here ^block-id-example",
].join("\n");

const off = (needle: string) => raw.indexOf(needle);

const headings = [
  { heading: "Title", level: 1, position: { start: { offset: off("# Title") } } },
  { heading: "9. 表格 Tables", level: 2, position: { start: { offset: off("## 9. 表格 Tables") } } },
  { heading: "sub", level: 3, position: { start: { offset: off("### sub") } } },
  { heading: "10. Next", level: 2, position: { start: { offset: off("## 10. Next") } } },
];

const blockStart = off("a block here ^block-id-example");
const blocks = {
  "block-id-example": {
    position: { start: { offset: blockStart }, end: { offset: raw.length } },
  },
};

describe("extractSubpathContent", () => {
  it("extracts a heading section up to the next same-level heading (including deeper subsections)", () => {
    const out = extractSubpathContent(raw, headings, blocks, "9. 表格 Tables");
    expect(out).toContain("## 9. 表格 Tables");
    expect(out).toContain("| a | b |");
    expect(out).toContain("### sub"); // deeper heading stays inside the section
    expect(out).toContain("deep");
    expect(out).not.toContain("## 10. Next"); // stops at the next h2
    expect(out).not.toContain("after");
  });

  it("matches heading text case-insensitively and ignoring extra whitespace", () => {
    expect(extractSubpathContent(raw, headings, blocks, "9.  表格 tables")).toContain("| a | b |");
  });

  it("extracts a block by its ^id (case-insensitive)", () => {
    const out = extractSubpathContent(raw, headings, blocks, "^Block-Id-Example");
    expect(out).toContain("a block here");
  });

  it("returns empty string for an unknown subpath", () => {
    expect(extractSubpathContent(raw, headings, blocks, "Nope")).toBe("");
    expect(extractSubpathContent(raw, headings, blocks, "^missing")).toBe("");
    expect(extractSubpathContent(raw, headings, blocks, "")).toBe("");
  });
});

describe("protectPluginCodeBlocks", () => {
  it("swaps a ```base fenced block for a data-base-inline placeholder", () => {
    const md = [
      "intro",
      "",
      "```base",
      "views:",
      "  - type: table",
      "```",
      "",
      "outro",
    ].join("\n");
    const out = protectPluginCodeBlocks(md);
    expect(out).not.toContain("```base");
    const m = out.match(/data-base-inline="([^"]+)"/);
    expect(m).not.toBeNull();
    expect(decodeURIComponent(m![1])).toBe("views:\n  - type: table");
    expect(out).toContain("intro");
    expect(out).toContain("outro");
  });

  it("handles multiple blocks and longer fences", () => {
    const md = "````base\na\n````\n\ntext\n\n```base\nb\n```";
    const out = protectPluginCodeBlocks(md);
    const all = [...out.matchAll(/data-base-inline="([^"]+)"/g)].map(x => decodeURIComponent(x[1]));
    expect(all).toEqual(["a", "b"]);
  });

  it("leaves non-base fenced blocks untouched", () => {
    const md = "```js\nconst base = 1;\n```";
    expect(protectPluginCodeBlocks(md)).toBe(md);
  });
});

describe("nested plugin fences", () => {
  it.each([
    "- entry\n  - sub\n\n    ```imgs\n    a.png\n    ```",
    "1. ```imgs\n   a.png\n   ```",
    "- entry\n\n\t```imgs\n\ta.png\n\t```",
    "> ~~~ imgs extra\n> a.png\n> ~~~~",
  ])("keeps the original container around %s", md => {
    expect(protectPluginCodeBlocks(md)).toBe(md.replace("imgs", "export-raw-imgs"));
  });

  it("uses the same de-indented YAML in a nested callout and in sub-page discovery", () => {
    const md = "> [!note]\n> - ~~~base\n>   views:\n>     - type: cards\n>   ~~~\n> next";
    const out = protectPluginCodeBlocks(md);
    expect(out).toContain("> - <div data-base-inline=");
    expect(out).toContain("> next");
    const yaml = decodeURIComponent(out.match(/data-base-inline="([^"]+)"/)![1]);
    expect(yaml).toBe("views:\n  - type: cards");
    expect([...inlineBaseBlocks(md)]).toEqual([yaml]);
  });

  it("ignores example queries and galleries inside literal code, and never collects incomplete Bases", () => {
    const md = "````md\n```base\nviews: []\n```\n~~~imgs\na.png\n~~~\n````";
    expect(protectPluginCodeBlocks(md)).toBe(md);
    expect([...inlineBaseBlocks(md + "\n\n> ```base\n> views: []")]).toEqual([]);
  });
});
