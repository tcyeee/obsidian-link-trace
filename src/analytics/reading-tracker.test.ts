import { webcrypto } from "node:crypto";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { getAnalyticsScriptTag } from "./analytics";

const collect = "https://stats.example/v1/collect/test";

function openPage(height: number, hidden = false, loading = false, fallback?: string, failCalls: number[] = [], details = false) {
	const script = getAnalyticsScriptTag({ collectUrl: collect, fallbackUrl: fallback, reading: true, details });
	const events = new Map<string, () => void>();
	const listen = (name: string, fn: () => void) => events.set(name, fn);
	const requests: { url: string; body: Record<string, unknown> }[] = [];
	let now = 0;
	const box = { top: 0, height };
	const image = { complete: !loading };
	const article = {
		querySelectorAll: () => [image],
		firstElementChild: { getBoundingClientRect: () => ({ top: box.top }) },
		lastElementChild: { getBoundingClientRect: () => ({ bottom: box.top + box.height }) },
		addEventListener: listen,
	};
	const document = {
		hidden, currentScript: { dataset: { collect, fallback } }, readyState: "loading",
		addEventListener: listen, querySelector: () => article,
	};
	runInNewContext(script.slice(script.indexOf(">") + 1, script.indexOf("</script>")), {
		document, innerHeight: 500,
		window: { document, innerWidth: 900, innerHeight: 500, addEventListener: listen, setInterval: (fn: () => void) => listen("timer", fn) },
		location: { protocol: "https:" }, crypto: webcrypto, performance: { now: () => now },
		fetch: async (url: string, options: RequestInit) => {
			expect(options).toMatchObject({ method: "POST", referrerPolicy: "no-referrer",
				credentials: "omit", keepalive: true, mode: "no-cors" });
			requests.push({ url, body: JSON.parse(String(options.body)) });
			if (failCalls.includes(requests.length)) throw new TypeError("offline");
			return {};
		},
	});
	events.get("DOMContentLoaded")();
	return {
		document, box, requests, image,
		async fire(time: number, name: string) {
			now = time;
			events.get(name)();
			await new Promise<void>(resolve => setImmediate(resolve));
			return requests[requests.length - 1].body;
		},
	};
}

describe("published reading tracker", () => {
	it("sends viewport and time offset only on an opted-in opening", async () => {
		const page = openPage(1000, false, false, undefined, [], true);
		expect(page.requests[0].body.details).toEqual({ width: 900, height: 500, utcOffset: expect.any(Number) });
		expect(await page.fire(10000, "timer")).not.toHaveProperty("details");
		expect(openPage(1000).requests[0].body).not.toHaveProperty("details");
	});

	it("retries the same opening and reading sequence, following the available host", async () => {
		const backup = "https://backup.example/v1/collect/test";
		const { requests, fire } = openPage(500, false, false, backup, [1, 4]);
		await fire(10000, "timer");
		await fire(20000, "timer");
		await fire(25000, "pagehide");
		expect(requests.map(r => r.url)).toEqual([
			collect, backup, backup.replace("collect", "reading"), backup.replace("collect", "reading"),
			collect.replace("collect", "reading"), collect.replace("collect", "reading"),
		]);
		expect(requests[0].body).toEqual(requests[1].body);
		expect(requests[3].body).toEqual(requests[4].body);
		expect(requests[2].body.visit).toBe(requests[0].body.visit);
	});

	it("pauses while hidden, caps idle time, resumes on interaction and flushes once", async () => {
		const { document, requests, fire } = openPage(2000, true);
		await fire(5000, "timer");
		expect(requests).toHaveLength(1);
		expect(requests[0]).toEqual({ url: collect, body: { visit: expect.stringMatching(/^[a-f0-9]{32}$/) } });
		document.hidden = false;
		await fire(10000, "visibilitychange");
		document.hidden = true;
		expect(await fire(18000, "visibilitychange")).toMatchObject({ activeMs: 8000, progress: 25, seq: 1 });
		await fire(50000, "timer");
		expect(requests).toHaveLength(2);
		document.hidden = false;
		await fire(60000, "visibilitychange");
		expect(await fire(110000, "timer")).toMatchObject({ activeMs: 38000, seq: 2 });
		await fire(120000, "timer");
		await fire(121000, "keydown");
		expect(await fire(125000, "pagehide")).toMatchObject({ activeMs: 42000, seq: 3 });
		await fire(125001, "visibilitychange");
		expect(requests).toHaveLength(4);
		for (const r of requests.slice(1)) {
			expect(r.url).toBe("https://stats.example/v1/reading/test");
			expect(r.body.visit).toBe(requests[0].body.visit);
		}
	});

	it("corrects a short page after image growth and keeps the deepest outline jump", async () => {
		const { box, fire } = openPage(400);
		expect(await fire(10000, "timer")).toMatchObject({ progress: 100, oneScreen: true });
		box.height = 2000;
		await fire(11000, "load");
		expect(await fire(20000, "timer")).toMatchObject({ progress: 25, oneScreen: false });
		box.top = -1499;
		await fire(21000, "hashchange");
		box.top = 0;
		await fire(22000, "scroll");
		expect(await fire(30000, "timer")).toMatchObject({ progress: 99, oneScreen: false });
		box.top = -1500;
		expect(await fire(31000, "pagehide")).toMatchObject({ progress: 100, oneScreen: false });
	});

	it("withholds provisional progress until a slow image settles", async () => {
		const { fire, box, image } = openPage(400, false, true);
		expect(await fire(10000, "timer")).not.toHaveProperty("progress");
		box.height = 2500;
		image.complete = true;
		await fire(12000, "load");
		expect(await fire(13000, "pagehide")).toMatchObject({ activeMs: 13000, progress: 20 });
	});

	it("reports only time if the article has no measurable height", async () => {
		const body = await openPage(0).fire(2000, "pagehide");
		expect(body.activeMs).toBe(2000);
		expect(body).not.toHaveProperty("progress");
	});
});
