import { webcrypto } from "node:crypto";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { buildStatsRows, getAnalyticsScriptTag, type PageSummary } from "./analytics";
import type { LinkTraceDetail } from "./link-trace";
import { periodStats, publishedRows, visitFields, visitLabel } from "./native-stats";

describe("published page tracker", () => {
	const day = 86400000;
	function visit(storage: unknown, page: string, now: number) {
		const collect = "https://stats.example/v1/collect/" + page;
		const script = getAnalyticsScriptTag({ collectUrl: collect });
		const fetch = vi.fn(async (_url: string, _options: RequestInit) => {});
		runInNewContext(script.slice(script.indexOf(">") + 1, script.indexOf("</script>")), {
			document: { currentScript: { dataset: { collect } } },
			location: { protocol: "https:" }, crypto: webcrypto, localStorage: storage,
			Date: { now: () => now }, fetch,
		});
		expect(fetch).toHaveBeenCalledExactlyOnceWith(collect, expect.objectContaining({
			method: "POST", credentials: "omit", referrerPolicy: "no-referrer", mode: "no-cors",
		}));
		return fetch.mock.calls[0][1].body;
	}

	it("reuses one page-specific random ID across days without extending its lifetime", () => {
		const items = new Map<string, string>();
		const storage = { getItem: items.get.bind(items), setItem: items.set.bind(items) };
		const id = visit(storage, "a", 0);
		expect(id).toMatch(/^[0-9a-f]{32}$/);
		expect(visit(storage, "a", 1)).toBe(id);
		expect(visit(storage, "b", 1)).not.toBe(id);
		expect(visit(storage, "a", 89 * day)).toBe(id);
		expect(visit(storage, "a", 90 * day)).not.toBe(id);
	});

	it("falls back to PV only when storage is unavailable or full", () => {
		expect(visit(undefined, "a", 0)).toBe("");
		expect(visit({ getItem: () => null, setItem: () => { throw Error(); } }, "a", 0)).toBe("");
	});
});

describe("native analytics", () => {
	const daily = Array.from({ length: 30 }, (_, i) => ({
		day: new Date(Date.UTC(2026, 11, 10 + i)).toISOString().slice(0, 10),
		count: i + 1, measured: i,
	}));
	const data: LinkTraceDetail = { views: 1000, daily, recent: [], visitors: { 7: 1, 14: 2, 30: 3 } };

	it("sums PV and coverage but uses distinct window estimates across UTC days", () => {
		expect(periodStats(data, 7)).toMatchObject({ views: 189, measured: 182, visitors: 1 });
		expect(periodStats(data, 14)).toMatchObject({ views: 329, measured: 315, visitors: 2 });
		expect(periodStats(data, 30)).toMatchObject({ views: 465, measured: 435, visitors: 3 });
		expect(periodStats(data, 7)?.daily).toEqual(daily.slice(-7));
	});

	it("does not call a missing day or missing UV a zero", () => {
		expect(periodStats({ ...data, daily: daily.filter((_, i) => i !== 27) }, 7)).toBeNull();
		expect(periodStats({ ...data, visitors: undefined }, 30)?.visitors).toBeNull();
		const legacy = daily.map(point => ({ ...point, measured: 0 }));
		const visitors = { 7: 0, 14: 0, 30: 0 };
		expect(periodStats({ ...data, daily: legacy, visitors }, 7)?.visitors).toBeNull();
		expect(periodStats({ ...data, daily: legacy.map(p => ({ ...p, count: 0 })), visitors }, 7)?.visitors).toBe(0);
	});

	it("weights time and end rate by their own sample counts across UTC days", () => {
		const points = daily.map(p => ({ ...p, activeMs: 0, durationSamples: 0, progressSamples: 0, reachedEnd: 0, oneScreen: 0 }));
		const detail = { ...data, daily: points };
		expect(periodStats(detail, 7)?.reading).toMatchObject({ averageMs: null, endRate: null });
		Object.assign(points[29], { activeMs: 6000, durationSamples: 2, progressSamples: 1 });
		Object.assign(points[22], { activeMs: 9000, durationSamples: 1, progressSamples: 3, reachedEnd: 2, oneScreen: 1 });
		expect(periodStats(detail, 7)?.reading).toMatchObject({ averageMs: 3000, endRate: 0 });
		expect(periodStats(detail, 14)?.reading).toMatchObject({ averageMs: 5000, durationSamples: 3, endRate: 0.5, short: 1 });
		points[29].reachedEnd = 2;
		expect(periodStats(detail, 30)?.reading).toBeNull();
		expect(periodStats(data, 30)?.reading).toBeNull();
	});

	it("uses 90 UTC days and a distinct visitor total for the whole window", () => {
		const history = Array.from({ length: 90 }, (_, i) => ({
			day: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), count: 1, measured: 1,
		}));
		expect(periodStats({ ...data, daily: history, visitors: { 90: 4 } }, 90)).toMatchObject({ views: 90, visitors: 4 });
		expect(periodStats(data, 90)).toBeNull();
	});

	it("distinguishes missing legacy fields from unknown context and genuine zeroes", () => {
		expect(visitFields()).toEqual(["—", "—", "—", "—"]);
		expect(visitFields({ device: "unknown", region: null, activeMs: 0, progress: 0, oneScreen: false }))
			.toEqual(["未知", "未知", "0 秒", "0%"]);
		expect(visitFields({ device: "phone", region: "SH", activeMs: 72000, progress: 100, oneScreen: true }))
			.toEqual(["上海", "手机", "1 分 12 秒", "100%（一屏短文）"]);
	});

	it("distinguishes recent, never visited, expired and missing timestamps", () => {
		expect(visitLabel(4, new Date(0), 180000)).toBe("3分钟前");
		expect(visitLabel(0, null)).toBe("尚无访问");
		expect(visitLabel(10, null)).toBe("近期暂无访问");
		expect(visitLabel(10, undefined)).toBe("暂时无法读取访问记录");
	});

	it("filters only confirmed zeroes and sorts by recency without modifying the default list", () => {
		const pages = ["a", "b", "c", "d", "e"].map(title => ({
			title, shareLink: title, path: title, publishedAt: null, filePath: title,
		}));
		const summaries = new Map<string, PageSummary>([
			["a", { views: 9, lastVisit: null }], ["b", { views: 0, lastVisit: null }],
			["c", { views: 1, lastVisit: new Date(2000) }], ["d", { views: 5, lastVisit: new Date(1000) }],
		]);
		const rows = buildStatsRows(pages, summaries);
		expect(publishedRows(rows, "zero").map(r => r.title)).toEqual(["b"]);
		expect(publishedRows(rows, "recent").map(r => r.title)).toEqual(["c", "d", "a", "b", "e"]);
		expect(publishedRows(rows, "views")[0].title).toBe("a");
		expect(publishedRows(buildStatsRows(pages, new Map()), "zero")).toEqual([]);
	});
});
