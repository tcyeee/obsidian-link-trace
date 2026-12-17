import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashBody } from "../core/note-hash";
import { buildHtml } from "./page-template";
import { collectNoteStyles, noteClasses, noteHash, readNoteStyles } from "./note-styles";

// Use the JSON subset of YAML to exercise Obsidian's frontmatter boundary in Node.
vi.mock("obsidian", () => ({
	getFrontMatterInfo: (raw: string) => ({ frontmatter: raw.split("---")[1] ?? "" }),
	parseYaml: JSON.parse,
}));

const note = (fm: object) => `---\n${JSON.stringify(fm)}\n---\nbody`;
class StyleRule {}
class KeyframesRule {}
class NestedDeclarations {}
const rule = (selectorText: string, cssText: string, cssRules: unknown[] = []) =>
	Object.assign(new StyleRule(), { selectorText, style: { cssText }, cssRules });

function documentWith(...rules: unknown[]): Document {
	return {
		styleSheets: [
			{ disabled: true, cssRules: [rule(".report", "display: none;")] },
			{ get cssRules() { throw new Error("cross origin"); } },
			{ media: { mediaText: "" }, cssRules: rules },
		],
		body: { classList: { contains: (name: string) => name === "theme-dark" } },
		defaultView: {
			CSSStyleRule: StyleRule, CSSKeyframesRule: KeyframesRule, CSSNestedDeclarations: NestedDeclarations,
			getComputedStyle: () => ({
				getPropertyValue: (key: string) => key === "--accent" ? "red" : "",
			}),
		},
	} as unknown as Document;
}

beforeEach(() => {
	vi.stubGlobal("CSS", { escape: (name: string) => name });
});
afterEach(() => vi.unstubAllGlobals());

describe("note-specific styles", () => {
	it("normalizes lists, scalar values and legacy cssclass, preferring cssclasses", () => {
		expect(noteClasses(note({ cssclasses: ["report", "宽屏", "report", 12], cssclass: "other" })))
			.toEqual(["report", "宽屏"]);
		expect(noteClasses(note({ cssclasses: "report wide" }))).toEqual(["report", "wide"]);
		expect(noteClasses(note({ cssclass: "report,wide" }))).toEqual(["report", "wide"]);
	});

	it("ignores malformed YAML, invalid class names and notes with no classes without reading CSS", () => {
		expect(readNoteStyles("---\n[\n---\nbody")).toBeUndefined();
		expect(readNoteStyles(note({ cssclasses: ['a"b', "<script>", null] }))).toBeUndefined();
		expect(noteClasses(note({ cssclasses: ["a\u0000b", "c\u001fd", "safe"] }))).toEqual(["safe"]);
		expect(readNoteStyles(note({ tags: ["report"] }))).toBeUndefined();
		expect(readNoteStyles("body")).toBeUndefined();
	});

	it("keeps only positive selector branches with the exact class, in source order", () => {
		const doc = documentWith(
			rule(".report h1, body, .report-card", "color: blue;"),
			rule(':is(.report, .other) :is(h2, h3)', "color: green;"),
			rule('[title=".report"]', "display: none;"),
			rule("body:not(.report)", "display: none;"),
			rule(".markdown-rendered.report", "color: red;"),
		);
		expect(collectNoteStyles(["report"], doc).css).toBe(
			".report h1 { color: blue; }\n:is(.report) :is(h2, h3) { color: green; }\n.markdown-rendered.report { color: red; }\n"
		);
		expect(collectNoteStyles(["missing"], doc).css).toBe("");
	});

	it("preserves conditional rules, nested styles, inherited variables and the theme", () => {
		const doc = documentWith({
			cssText: "@media (width > 600px) { ... }",
			cssRules: [
				rule(".theme-dark .report", "--h1-color: var(--accent); --file-line-width: 900px;", [
					rule("& p", "color: var(--accent);"),
				]),
				rule(".unrelated", "--secret: hidden;"),
			],
		});
		const { theme, css } = collectNoteStyles(["report"], doc);
		expect(theme).toBe("theme-dark");
		expect(css).toContain(":root { --accent: red; }");
		expect(css).toContain("@media (width > 600px) {\n.theme-dark .report");
		expect(css).toContain("& p { color: var(--accent); }");
		expect(css).toContain("max-width: var(--file-line-width, 780px)");
		expect(css).toContain("color: var(--h1-color, inherit)");
		expect(css).not.toContain("--secret");
	});

	it("keeps scoped nested declarations but skips keyframes", () => {
		const nested = Object.assign(new NestedDeclarations(), { style: { cssText: "color: red;" } });
		const frames = Object.assign(new KeyframesRule(), { cssText: "@keyframes fade {}", cssRules: [nested] });
		const doc = documentWith(rule(".report", "", [frames, nested]));
		expect(collectNoteStyles(["report"], doc).css).toBe(".report { color: red; }\n");
	});

	it("excludes resource declarations while keeping safe properties", () => {
		const style = {
			cssText: 'color: red; background-image: url("app://local/private.png");',
			0: "color", 1: "background-image", length: 2,
			getPropertyValue: (name: string) => name === "color" ? "red" : "url(app://local/private.png)",
			getPropertyPriority: () => "",
		};
		const doc = documentWith(Object.assign(rule(".report", ""), { style }));
		const { css } = collectNoteStyles(["report"], doc);
		expect(css).toContain("color: red;");
		expect(css).not.toContain("private.png");
	});

	it("exports the reading classes and prevents CSS strings from ending the style tag", () => {
		const styles = collectNoteStyles(["report", "wide"], documentWith(
			rule(".report::after", 'content: "</StYle><script>";')
		));
		const html = buildHtml("Title", "body", styles.css, undefined, undefined, styles);
		expect(html).toContain('class="markdown-preview-view markdown-rendered report wide"');
		expect(html.match(/<\/style>/gi)).toHaveLength(1);
		expect(buildHtml("Title", "body", "")).toContain('<div class="markdown-preview-view">');
	});

	it("hashes the actual note styles independently of unrelated edits or publish metadata", () => {
		const raw = note({ cssclasses: ["report"] });
		const red = rule(".report", "color: red;");
		const styles = collectNoteStyles(["report"], documentWith(red));
		const hash = noteHash(raw, styles);
		expect(noteHash(note({ share_link: "url" }), undefined)).toBe(hashBody("body"));
		expect(noteHash(note({ cssclasses: ["report"], share_hash: hash }),
			collectNoteStyles(["report"], documentWith(red, rule(".other", "color: blue;"))))).toBe(hash);
		expect(noteHash(raw, collectNoteStyles(["report"], documentWith(rule(".report", "color: blue;"))))).not.toBe(hash);
		expect(noteHash(raw, collectNoteStyles(["report"], documentWith()))).not.toBe(hash);
		expect(noteHash(raw, { ...styles, classes: ["other"] })).not.toBe(hash);
		expect(noteHash(raw, undefined)).not.toBe(hash);
	});
});
