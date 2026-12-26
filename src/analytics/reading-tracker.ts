// Embedded verbatim in the published HTML. Keep this function self-contained,
// including its constants, and independent of the plugin and vault.
export function trackReading(collect: string, visitor: string, randomId: () => string,
	post: (url: string, body: string) => Promise<Response>, details = false): void {
	const doc = window.document;
	const visit = randomId();
	const opened = post(collect, JSON.stringify({
		visit, visitor: visitor || undefined,
		details: details ? { width: window.innerWidth, height: window.innerHeight, utcOffset: -new Date().getTimezoneOffset() } : undefined,
	})).catch(() => null);
	const endpoint = collect.replace("/collect/", "/reading/");
	const idleMs = 30_000;
	const start = () => {
		const article = doc.querySelector<HTMLElement>(".markdown-preview-view");
		// Images without a reserved size can make the initial page look complete.
		// Don't wait for off-screen lazy images that may never start loading.
		const pending = article ? Array.from(article.querySelectorAll("img"))
			.filter(img => !img.complete && img.loading !== "lazy") : [];
		let visible = !doc.hidden;
		let last = performance.now();
		let deadline = last + idleMs;
		let active = 0;
		let deepest = 0;
		let progress: number | undefined;
		let oneScreen: boolean | undefined;
		let seq = 0;
		let previous = "";

		const tick = (now: number) => {
			if (visible) active += Math.max(0, Math.min(now, deadline) - last);
			last = now;
		};
		const measure = () => {
			if (!visible || !article) return;
			// Exclude the footer, container padding and extra flex space on short pages.
			const first = article.firstElementChild;
			const end = article.lastElementChild;
			if (!first || !end) return;
			const top = first.getBoundingClientRect().top;
			const bottom = end.getBoundingClientRect().bottom;
			const height = bottom - top;
			if (height <= 0 || top >= innerHeight) return;
			// Keep a depth in pixels. A late image can increase the denominator
			// after the old end was visible. Never round a near miss up to 100%.
			deepest = Math.max(deepest, Math.min(height, innerHeight - top));
			progress = Math.min(100, Math.floor(100 * deepest / height));
			oneScreen = progress === 100 && height <= innerHeight;
		};
		const report = () => {
			if (!visible) return;
			tick(performance.now());
			measure();
			const activeMs = Math.min(86_400_000, Math.floor(active));
			const snapshot = pending.some(img => !img.complete)
				? { activeMs } : { activeMs, progress, oneScreen };
			const key = JSON.stringify(snapshot);
			if (key === previous) return;
			previous = key;
			const body = JSON.stringify({ visit, seq: ++seq, ...snapshot });
			// The opening must commit before the first update. Replays and
			// out-of-order deliveries carry the same absolute measurements.
			void opened.then(response => response && post(endpoint, body)).catch(() => {
				if (previous === key) previous = "";
			});
		};
		const activity = () => {
			if (!visible) return;
			const now = performance.now();
			tick(now);
			deadline = now + idleMs;
		};
		const pause = () => {
			report();
			visible = false;
		};
		const resume = () => {
			if (visible || doc.hidden) return;
			visible = true;
			last = performance.now();
			deadline = last + idleMs;
			measure();
		};
		doc.addEventListener("visibilitychange", () => doc.hidden ? pause() : resume());
		window.addEventListener("pagehide", pause);
		window.addEventListener("pageshow", resume);
		for (const event of ["pointerdown", "pointermove", "keydown", "touchstart", "wheel"]) {
			window.addEventListener(event, activity, { passive: true });
		}
		window.addEventListener("scroll", () => { activity(); measure(); }, { passive: true });
		window.addEventListener("hashchange", measure);
		window.addEventListener("resize", measure);
		if (article) {
			article.addEventListener("load", measure, true);
			article.addEventListener("error", measure, true);
			if (typeof ResizeObserver !== "undefined") new ResizeObserver(measure).observe(article);
		}
		measure();
		window.setInterval(report, 10_000);
	};
	if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", start, { once: true });
	else start();
}
