import { describe, it, expect } from "vitest";
import { getAnalyticsScriptTag, extractPathname, buildStatsRows, type PublishedPage } from "./analytics";

describe("getAnalyticsScriptTag", () => {
	it("escapes the collector URL in the HTML attribute", () => {
		const html = getAnalyticsScriptTag({ collectUrl: 'https://x/count?a=1&b="2"' });
		expect(html).toContain('data-collect="https://x/count?a=1&amp;b=&quot;2&quot;"');
	});
});

describe("extractPathname", () => {
	it("从完整 URL 提取 pathname", () => {
		expect(extractPathname("https://cdn.example.com/notes/ab3")).toBe("/notes/ab3");
	});

	it("忽略 query 与 hash", () => {
		expect(extractPathname("https://x.com/notes/ab3?a=1#h")).toBe("/notes/ab3");
	});

	it("非法或空输入返回 null", () => {
		expect(extractPathname("")).toBeNull();
		expect(extractPathname("not a url")).toBeNull();
	});
});

describe("buildStatsRows", () => {
	const pages: PublishedPage[] = [
		{ path: "/notes/a", title: "A", shareLink: "https://x/notes/a", publishedAt: 100, filePath: "A.md" },
		{ path: "/notes/b", title: "B", shareLink: "https://x/notes/b", publishedAt: 200, filePath: "B.md" },
		{ path: "/notes/c", title: "C", shareLink: "https://x/notes/c", publishedAt: 300, filePath: "C.md" },
	];

	it("按访问数降序对齐命中，未命中页标记为未知", () => {
		const hits = new Map([
			["https://x/notes/a", { views: 50 }],
			["https://x/notes/c", { views: 120 }],
		]);
		const rows = buildStatsRows(pages, hits);
		expect(rows.map((r) => [r.title, r.untracked ? null : r.views])).toEqual([
			["C", 120],
			["A", 50],
			["B", null],
		]);
	});

	it("访问数相同时按发布时间降序", () => {
		const rows = buildStatsRows(pages, new Map());
		// 全部未注册 → 发布时间晚的在前
		expect(rows.map((r) => r.title)).toEqual(["C", "B", "A"]);
	});

	it("不改动原数组", () => {
		const copy = [...pages];
		buildStatsRows(pages, new Map());
		expect(pages).toEqual(copy);
	});
});
