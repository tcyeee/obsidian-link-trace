import { describe, expect, it, vi } from "vitest";
import { groupVisits, VisitHistory, type VisitEntry } from "./visitor-groups";

function entry(ip: string | null, device: string, visitorKey?: string): VisitEntry {
	return {
		date: new Date("2026-12-26T00:01:00Z"),
		visit: { ip, device, visitorKey, region: "GD", activeMs: null, progress: null, oneScreen: null },
	};
}

describe("per-page visitor groups", () => {
	it("keeps the latest address and matches a browser across changes of network", () => {
		const latest = entry("192.0.2.1", "phone", "a");
		const previous = entry("2001:db8::7", "phone", "a");
		const other = entry("192.0.2.1", "phone", "b");
		const groups = groupVisits([latest, other, previous]);
		expect(groups).toMatchObject([
			{ inferred: false, entries: [latest, previous] },
			{ inferred: false, entries: [other] },
		]);
	});

	it("only infers matches from both IP and device, without merging unmeasured views", () => {
		const groups = groupVisits([
			entry("192.0.2.1", "phone"), entry("192.0.2.1", "desktop"), entry("192.0.2.1", "phone"),
			entry("192.0.2.1", "phone", "a"), entry("192.0.2.1", "unknown"), entry(null, "phone"),
			{ date: new Date() },
		]);
		expect(groups.map(g => [g.inferred, g.entries.length])).toEqual([[true, 2], [true, 1], [false, 1]]);
	});

	it("limits each window to the snapshot UTC days and resumes failed pages at the same cursor", async () => {
		const first = entry("192.0.2.1", "phone");
		const history = new VisitHistory({
			views: 40, daily: [{ day: "2026-12-26", count: 2 }], recent: [first.date], visits: [first.visit], olderBefore: 40,
		});
		const older = (time: string) => ({ date: new Date(time), visit: first.visit });
		const page = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({
			entries: [older("2026-12-26T00:00:00Z"), older("2026-12-25T23:59:59Z"), older("2026-12-19T23:59:59Z")],
			olderBefore: 37,
		}).mockResolvedValueOnce({ entries: [older("2026-12-13T00:00:00Z")], olderBefore: null });
		expect(history.hasMore(1)).toBe(true);
		await expect(history.next(page)).rejects.toThrow("offline");
		await history.next(page);
		expect(history.window(1)).toHaveLength(2);
		expect(history.window(7)).toHaveLength(3);
		expect(history.hasMore(7)).toBe(false);
		expect(history.hasMore(14)).toBe(true);
		await history.next(page);
		expect(history.hasMore(30)).toBe(false);
		expect(history.window(14)).toHaveLength(5);
		expect(page.mock.calls).toEqual([[40], [40], [37]]);
	});
});
