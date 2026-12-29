import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SecretStorage } from "obsidian";
import { readOlderVisits, pageId, readSummaries, readDetail, registerPage } from "./link-trace";
import { buildStatsRows, canReadAnalytics, getAnalyticsScriptTag } from "./analytics";

const request = vi.hoisted(() => vi.fn());
vi.mock("obsidian", () => ({ requestUrl: request }));

const token = "a".repeat(64);
const endpoint = "https://stats.viii.me";
const backup = "https://stats.tcyeee.top";
const link = "https://one.example/notes/abc";
const other = "https://two.example/notes/abc";
function secrets() {
	const values = new Map<string, string>();
	return {
		getSecret: (id: string) => values.get(id) ?? null,
		setSecret: (id: string, value: string) => values.set(id, value),
	} as unknown as SecretStorage;
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	request.mockReset().mockImplementation(async ({ url }) =>
		url.endsWith("/register") ? { status: 200, json: { token } } : { status: 204 });
});
afterEach(() => vi.unstubAllGlobals());

describe("Link Trace analytics", () => {
	it("does not leak the URL or credentials into the collector, and reuses registration", async () => {
		const storage = secrets();
		const [a, b] = await Promise.all([link, other].map(url => registerPage(storage, url)));
		expect(request).toHaveBeenCalledTimes(3);
		expect(request.mock.calls[0][0].headers).toEqual({});
		expect(request.mock.calls[0][0].url).toBe(endpoint + "/v1/register");
		expect(request.mock.calls[1][0].headers.Authorization).toBe("Bearer " + token);
		expect(JSON.stringify(request.mock.calls)).not.toContain("notes/abc");
		expect(a).not.toEqual(b);
		expect(await registerPage(storage, link + "?utm=1#section")).toEqual(a);
		expect(pageId("b".repeat(64), link)).not.toBe(pageId(token, link));
		const html = getAnalyticsScriptTag(a);
		expect(html).toContain(endpoint + "/v1/collect/" + pageId(token, link));
		expect(html).toContain(backup + "/v1/collect/" + pageId(token, link));
		expect(html).toMatch(/referrerPolicy:\s*"no-referrer"/);
		expect(html).not.toContain(token);
		expect(html).not.toContain(link);
	});

	it("only embeds reading tracking after the server advertises support", async () => {
		const storage = secrets();
		expect(getAnalyticsScriptTag(await registerPage(storage, link))).not.toContain("visibilitychange");
		request.mockResolvedValueOnce({ status: 204, headers: { "X-Link-Trace-Reading": "1" } });
		const tag = getAnalyticsScriptTag(await registerPage(storage, link));
		expect(tag).toContain("visibilitychange");
		expect(tag).not.toContain(token);
		const detail = { views: 1, daily: [], recent: ["2026-12-17T08:00:00Z"], readingSince: "2026-12-17",
			visits: [{ device: "tablet", visitorKey: "invalid", activeMs: -5, progress: 150, oneScreen: true }] };
		request.mockResolvedValueOnce({ status: 200, json: detail });
		expect((await readDetail(storage, link))?.visits?.[0]).toMatchObject({
			device: "tablet", visitorKey: undefined, activeMs: null, progress: null, oneScreen: false,
		});
		request.mockResolvedValueOnce({ status: 200, json: { ...detail, visits: [] } });
		expect((await readDetail(storage, link))?.visits).toBeUndefined();
	});

	it("requests detailed visits by default and requires both server capabilities", async () => {
		const storage = secrets();
		expect((await registerPage(storage, link)).details).toBe(false);
		expect(request.mock.calls[1][0].url).toBe(endpoint + "/v1/pages/" + pageId(token, link) + "?details=true");
		for (const [reading, details] of [["1", "0"], ["0", "1"], ["1", "1"]]) {
			request.mockResolvedValueOnce({ status: 204, headers: {
				"X-Link-Trace-Reading": reading, "X-Link-Trace-Details": details,
			} });
			expect((await registerPage(storage, link)).details).toBe(reading === "1" && details === "1");
		}
	});

	it("keeps IPs aligned with visits and only accepts descending history", async () => {
		const storage = secrets();
		await registerPage(storage, link);
		const openedAt = "2026-12-17T08:00:00Z";
		const visitorKey = "a1".repeat(32);
		const row = { openedAt, viewNo: 4, visitorKey, ip: "2001:db8::1", region: "SH", device: "phone" };
		request.mockResolvedValueOnce({ status: 200, json: {
			views: 5, daily: [], recent: [openedAt], visits: [{ ip: "192.0.2.3", visitorKey }], olderBefore: 5,
		} });
		expect(await readDetail(storage, link)).toMatchObject({ visits: [{ ip: "192.0.2.3", visitorKey }], olderBefore: 5 });
		request.mockResolvedValueOnce({ status: 200, json: { entries: [row], olderBefore: 4 } });
		expect(await readOlderVisits(storage, link, 5)).toMatchObject({
			entries: [{ visit: { ip: row.ip, region: row.region, visitorKey }, date: new Date(openedAt) }], olderBefore: 4,
		});
		expect(request.mock.calls[request.mock.calls.length - 1][0].headers.Authorization).toBe("Bearer " + token);
		request.mockResolvedValueOnce({ status: 200, json: { entries: [row, row] } });
		await expect(readOlderVisits(storage, link, 5)).rejects.toThrow("Invalid visit");
	});

	it("never enrolls on read or shares keys across vaults", async () => {
		const storage = secrets();
		expect(await readDetail(storage, link)).toBeUndefined();
		expect(request).not.toHaveBeenCalled();
		await registerPage(storage, link);
		expect(await readDetail(secrets(), link)).toBeUndefined();
		expect(await readSummaries(secrets(), [link])).toEqual(new Map());
		expect(request).toHaveBeenCalledTimes(2);
	});

	it("distinguishes a page awaiting republication from an outage", async () => {
		const storage = secrets();
		await registerPage(storage, link);
		request.mockResolvedValueOnce({ status: 404 });
		expect(await readDetail(storage, other)).toBeUndefined();
		request.mockResolvedValueOnce({ status: 503 }).mockResolvedValueOnce({ status: 503 });
		expect(await readDetail(storage, link)).toBeNull();
		request.mockResolvedValueOnce({ status: 404 });
		expect(await readSummaries(storage, [link])).toBeNull();
	});

	it("reuses the existing production credential and sends all reads to the built-in origin", async () => {
		const storage = secrets();
		storage.setSecret("link-trace-ac526c889f9c79b7a4bb585f1c629c97", token);
		await registerPage(storage, link);
		request.mockResolvedValueOnce({ status: 200, json: { views: 1, recent: [], daily: [] } });
		expect((await readDetail(storage, link))?.views).toBe(1);
		request.mockResolvedValueOnce({ status: 200, json: [] });
		await readSummaries(storage, [link]);
		expect(request.mock.calls.map(([r]) => r.url)).toEqual([
			endpoint + "/v1/pages/" + pageId(token, link) + "?details=true",
			endpoint + "/v1/stats/" + pageId(token, link),
			endpoint + "/v1/stats",
		]);
	});

	it("returns per-host counts, distinguishes missing pages, and ignores old public cache", async () => {
		const storage = secrets();
		await registerPage(storage, link);
		request.mockResolvedValueOnce({ status: 200, json: [{ id: pageId(token, link), views: 0 }] });
		const counts = await readSummaries(storage, [link, other]);
		expect(counts).toEqual(new Map([[link, { views: 0 }]]));
		const pages = [link, other].map(shareLink => ({
			shareLink, path: "/notes/abc", title: "", publishedAt: null, filePath: "", cachedViews: 123,
		}));
		expect(buildStatsRows(pages, counts!).map(p => [p.views, p.untracked])).toEqual([[0, false], [0, true]]);
	});

	it("reads last visit times in a single batch and never turns a failed batch into zeroes", async () => {
		const storage = secrets();
		await registerPage(storage, link);
		const timestamp = "2026-07-01T02:30:00Z";
		request.mockResolvedValueOnce({ status: 200, json: [
			{ id: pageId(token, link), views: 7, lastVisit: timestamp },
			{ id: pageId(token, other), views: 3, lastVisit: null },
		] });
		const summaries = await readSummaries(storage, [link, other]);
		expect(summaries?.get(link)).toEqual({ views: 7, lastVisit: new Date(timestamp) });
		expect(summaries?.get(other)).toEqual({ views: 3, lastVisit: null });
		expect(request).toHaveBeenCalledTimes(3);
		request.mockResolvedValueOnce({ status: 503 }).mockResolvedValueOnce({ status: 503 });
		expect(await readSummaries(storage, [link, other])).toBeNull();
	});

	it("rejects the whole summary batch when a row is malformed", async () => {
		const storage = secrets();
		await registerPage(storage, link);
		const id = pageId(token, link);
		for (const invalid of [null, 42, {}, { id: "bad", views: 1 }, { id, views: -1 }, { id, views: "2" }]) {
			request.mockResolvedValueOnce({ status: 200, json: [{ id, views: 1 }, invalid] });
			expect(await readSummaries(storage, [link])).toBeNull();
		}
	});

	it("enrolls and publishes on backup, keeping the original ID and retrying primary after five minutes", async () => {
		vi.useFakeTimers();
		try {
			const storage = secrets();
			request.mockRejectedValueOnce(new Error("TLS"));
			const config = await registerPage(storage, link);
			const id = pageId(token, link);
			expect(config.collectUrl).toBe(endpoint + "/v1/collect/" + id);
			expect(config.fallbackUrl).toBe(backup + "/v1/collect/" + id);
			request.mockResolvedValueOnce({ status: 200, json: [] });
			await readSummaries(storage, [link]);
			vi.advanceTimersByTime(5 * 60_000);
			await registerPage(storage, link);
			expect(request.mock.calls.map(([r]) => r.url)).toEqual([
				endpoint + "/v1/register", backup + "/v1/register", backup + "/v1/pages/" + id + "?details=true",
				backup + "/v1/stats", endpoint + "/v1/pages/" + id + "?details=true",
			]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("retries a block page and a backup outage without changing the vault token", async () => {
		const storage = secrets();
		await registerPage(storage, link);
		request.mockClear()
			.mockResolvedValueOnce({ status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } })
			.mockResolvedValueOnce({ status: 200, json: [] })
			.mockResolvedValueOnce({ status: 502 })
			.mockResolvedValueOnce({ status: 200, json: [] });
		expect(await readSummaries(storage, [link])).toEqual(new Map());
		expect(await readSummaries(storage, [link])).toEqual(new Map());
		expect(request.mock.calls.map(([r]) => new URL(r.url).origin)).toEqual([endpoint, backup, backup, endpoint]);
		for (const [r] of request.mock.calls) expect(r.headers.Authorization).toBe("Bearer " + token);
	});

	it.each([401, 403, 404, 429])("does not retry HTTP %i on the second origin", async status => {
		const storage = secrets();
		await registerPage(storage, link);
		request.mockClear().mockResolvedValueOnce({ status, headers: { "content-type": "text/html" } });
		expect(await readDetail(storage, link)).toBe(status === 404 ? undefined : null);
		expect(request).toHaveBeenCalledTimes(1);
	});

	it("clears the window timer on both timeout and successful retry", async () => {
		vi.useFakeTimers();
		try {
			const storage = secrets();
			request.mockReturnValueOnce(new Promise(() => {})).mockReturnValueOnce(new Promise(() => {}));
			const failure = expect(registerPage(storage, link)).rejects.toThrow("Analytics timeout");
			await vi.advanceTimersByTimeAsync(4000);
			await failure;
			await registerPage(storage, link);
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("handles outages without falling back to the public backend", async () => {
		const storage = secrets();
		const settings = { analyticsProvider: "link-trace" as const, goatcounterEndpoint: endpoint };
		expect(canReadAnalytics(settings)).toBe(true);
		expect(canReadAnalytics({ ...settings, analyticsProvider: "off" })).toBe(false);
		request.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"));
		await expect(registerPage(storage, link)).rejects.toThrow();
		await registerPage(storage, link);
		request.mockResolvedValueOnce({ status: 401 });
		expect(await readDetail(storage, link)).toBeNull();
		request.mockResolvedValueOnce({ status: 200, json: { views: 1, recent: ["2026-07-01T02:30:00Z"], daily: [] } });
		expect((await readDetail(storage, link))?.recent[0].getUTCHours()).toBe(2);
	});
});
