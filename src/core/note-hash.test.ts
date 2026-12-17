import { describe, it, expect } from "vitest";
import { stripFrontmatter, hashBody, hashNoteBody } from "./note-hash";

describe("stripFrontmatter", () => {
	it("removes a leading frontmatter block", () => {
		const raw = "---\nshare_link: https://x/ab\n---\n# Title\nbody";
		expect(stripFrontmatter(raw)).toBe("# Title\nbody");
	});

	it("only treats a delimiter on its own line as the end of note properties", () => {
		expect(stripFrontmatter("---\ncssclasses: [report---wide]\n---\nbody")).toBe("body");
		expect(stripFrontmatter("---\n---\nbody\n---\nmore")).toBe("body\n---\nmore");
	});

	it("returns the input unchanged when there is no frontmatter", () => {
		expect(stripFrontmatter("# Title\nbody")).toBe("# Title\nbody");
	});

	it("requires complete delimiter lines and consumes exactly one closing line break", () => {
		const body = "\r\n# Title\r\n---\r\n| --- | --- |";
		const header = '\uFEFF--- \r\ntitle: "a --- b"\r\nsummary: |\r\n  ---\r\n---\t\r\n';
		expect(stripFrontmatter(header + body)).toBe(body);
		expect(stripFrontmatter("---\n---")).toBe("");
	});

	it.each(["--- title\ntext\n---\n", "---\n# Title\n|---|---|", "----\ntext\n----", "intro\n---\ntext\n---"])(
		"keeps incomplete headers and Markdown rules intact: %s",
		(raw) => expect(stripFrontmatter(raw)).toBe(raw)
	);
});

describe("hashNoteBody", () => {
	it("preserves existing LF fingerprints across BOM, mixed line endings and metadata-only edits", () => {
		const expected = hashBody("A\nB\nC\n");
		expect(hashNoteBody("\uFEFFA\r\nB\rC\n")).toBe(expected);
		expect(hashNoteBody("---\r\nshare_views: 1\r\n---\r\nA\r\nB\r\nC\r\n")).toBe(expected);
		expect(hashNoteBody("---\nshare_views: 2\n---\nA\nB\nC\n")).toBe(expected);
	});

	it("keeps hard breaks, indentation, blank lines and final newlines significant", () => {
		const bodies = ["a\nb", "a  \nb", "a\n    b", "a\n\nb", "a\nb\n"];
		expect(new Set(bodies.map(body => hashNoteBody(body))).size).toBe(bodies.length);
	});
});

describe("hashBody", () => {
	it("is stable for identical input", () => {
		expect(hashBody("# Title\nbody")).toBe(hashBody("# Title\nbody"));
	});

	it("changes when the body changes", () => {
		expect(hashBody("# Title\nbody")).not.toBe(hashBody("# Title\nbody!"));
	});

	it("is unaffected by frontmatter-only changes once stripped", () => {
		const a = "---\nshare_link: https://x/ab\n---\n# Title\nbody";
		const b = "---\nshare_link: https://x/ab\nshare_time: 2026-06-15\nshare_hash: zzz\n---\n# Title\nbody";
		expect(hashBody(stripFrontmatter(a))).toBe(hashBody(stripFrontmatter(b)));
	});
});
