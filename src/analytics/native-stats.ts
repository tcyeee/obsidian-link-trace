import { Notice } from "obsidian";
import { getLanguage, t } from "../core/i18n";
import type { StatsRow } from "./analytics";
import type { LinkTraceDetail, StatsDays, Visit, readOlderVisits } from "./link-trace";

export type ListMode = "views" | "recent" | "zero";

/** DOM listeners cannot await an update or report its rejection. */
export function onRepublishClick(republish: () => Promise<void>): () => void {
	return () => {
		void republish().catch((error: unknown) => {
			const message = error instanceof Error ? error.message : typeof error === "string" ? error : t("toast.unknownError");
			new Notice(t("toast.publishFailed", { error: message }));
		});
	};
}

/** A stale note already has its own prominent update button in the share popover. */
export function renderRepublishPrompt(parent: HTMLElement, republish?: () => Promise<void>): void {
	parent.createDiv({ cls: "opal-period-note", text: t("stats.republish") });
	if (!republish) return;
	const button = parent.createEl("button", {
		cls: "opal-stats-republish mod-cta",
		text: t("popover.btn.update"),
	});
	const submit = async () => {
		if (button.disabled) return;
		button.disabled = true;
		button.setText(t("toast.uploading"));
		try {
			await republish();
		} finally {
			button.disabled = false;
			button.setText(t("popover.btn.update"));
		}
	};
	button.addEventListener("click", onRepublishClick(submit));
}

export function publishedRows(rows: StatsRow[], mode: ListMode): StatsRow[] {
	if (mode === "zero") return rows.filter(row => !row.untracked && row.views === 0);
	if (mode === "recent") {
		return [...rows].sort((a, b) => (b.lastVisit?.getTime() ?? 0) - (a.lastVisit?.getTime() ?? 0));
	}
	return rows;
}

export function visitLabel(views: number, latest?: Date | null, now = Date.now()): string {
	if (!views) return t("stats.never");
	if (!latest) return t(latest === null ? "stats.detail.noTrend" : "popover.stats.recentVisitsUnavailable");
	const minutes = Math.floor((now - latest.getTime()) / 60000);
	if (minutes < 1) return t("stats.justNow");
	const relative = new Intl.RelativeTimeFormat(getLanguage());
	if (minutes < 60) return relative.format(-minutes, "minute");
	if (minutes < 1440) return relative.format(-Math.floor(minutes / 60), "hour");
	return relative.format(-Math.floor(minutes / 1440), "day");
}

function readingStats(daily: LinkTraceDetail["daily"]) {
	let ms = 0, durationSamples = 0, progressSamples = 0, reachedEnd = 0, short = 0;
	for (const p of daily) {
		if (![p.activeMs, p.durationSamples, p.progressSamples, p.reachedEnd, p.oneScreen]
			.every(n => Number.isSafeInteger(n) && n >= 0)
			|| p.durationSamples > p.count || p.progressSamples > p.count
			|| p.reachedEnd > p.progressSamples || p.oneScreen > p.reachedEnd
			|| p.activeMs > p.durationSamples * 86400000) return null;
		ms += p.activeMs;
		durationSamples += p.durationSamples;
		progressSamples += p.progressSamples;
		reachedEnd += p.reachedEnd;
		short += p.oneScreen;
	}
	return {
		averageMs: durationSamples ? ms / durationSamples : null, durationSamples,
		endRate: progressSamples ? reachedEnd / progressSamples : null, progressSamples, reachedEnd, short,
	};
}

function duration(ms: number | null): string {
	if (ms == null) return t("stats.views.unknown");
	const seconds = Math.round(ms / 1000);
	return t(seconds >= 60 ? "stats.minutesSeconds" : "stats.seconds", {
		min: String(Math.floor(seconds / 60)), sec: String(seconds % 60),
	});
}

/** All ranges end on the final UTC day in the server snapshot, even across local midnight. */
export function periodStats(data: LinkTraceDetail, days: StatsDays) {
	const daily = data.daily.slice(-days);
	if (daily.length !== days || !daily.every((p, i) =>
		Date.parse(p.day) === Date.parse(daily[0].day) + i * 86400000)) return null;
	const views = daily.reduce((sum, p) => sum + p.count, 0);
	const measured = daily.reduce((sum, p) => sum + (p.measured ?? 0), 0);
	const uv = data.visitors?.[days];
	const valid = Number.isSafeInteger(uv) && uv >= 0 && uv <= measured && (uv > 0 || views === 0)
		&& daily.every(p => Number.isSafeInteger(p.measured) && p.measured >= 0 && p.measured <= p.count);
	return { daily, views, measured, visitors: valid ? uv : null, reading: readingStats(daily) };
}

export function renderPeriod(parent: HTMLElement, data: LinkTraceDetail, days: StatsDays): void {
	parent.empty();
	const period = periodStats(data, days);
	if (!period) {
		parent.createDiv({ cls: "opal-detail-empty", text: t("stats.periodUnavailable") });
		return;
	}
	const { daily, views, measured, visitors } = period;
	const metrics = parent.createDiv({ cls: "opal-period-metrics" });
	for (const [key, count] of [["stats.periodViews", views], ["stats.visitors", visitors]] as const) {
		const metric = metrics.createDiv();
		metric.createSpan({ text: t(key) });
		metric.createEl("strong", { text: count?.toLocaleString() ?? t("stats.views.unknown") });
	}
	const { reading } = period;
	if (data.readingSince !== undefined) {
		const average = metrics.createDiv();
		average.createSpan({ text: t("stats.averageTime") });
		average.createEl("strong", { text: duration(reading?.averageMs) });
		if (reading?.durationSamples) {
			average.createSpan({ text: t("stats.samples", { n: reading.durationSamples.toLocaleString() }) });
		}
		const rate = metrics.createDiv();
		rate.createSpan({ text: t("stats.endRate") });
		rate.createEl("strong", { text: reading?.endRate == null ? t("stats.views.unknown")
			: reading.endRate.toLocaleString(getLanguage(), { style: "percent", maximumFractionDigits: 1 }) });
		if (reading?.progressSamples) {
			rate.createSpan({ text: ` (${reading.reachedEnd}/${reading.progressSamples})` });
		}
		if (reading?.short) parent.createDiv({ cls: "opal-period-note",
			text: t("stats.shortSamples", { n: reading.short.toLocaleString() }) });
		if (data.readingSince) parent.createDiv({ cls: "opal-period-note",
			text: t("stats.readingSince", { day: data.readingSince }) });
		if (views && (!reading?.durationSamples || !reading?.progressSamples)) {
			parent.createDiv({ cls: "opal-period-note", text: t("stats.readingUnavailable") });
		}
	}
	if (visitors === null || measured < views) {
		parent.createDiv({
			cls: "opal-period-note",
			text: visitors === null ? t("stats.uvUnavailable") : t("stats.coverage", {
				measured: measured.toLocaleString(), views: views.toLocaleString(),
			}),
		});
	}
	const max = Math.max(1, ...daily.map(p => p.count));
	const chart = parent.createDiv({ cls: "opal-detail-spark" });
	for (const point of daily) {
		const bar = chart.createDiv({ cls: "opal-detail-spark-bar" });
		bar.setCssProps({ "--opal-bar-h": `${Math.round(point.count / max * 100)}%` });
		bar.setAttribute("aria-label", `${point.day} UTC · ${t("stats.viewsCount", { count: point.count.toLocaleString() })}`);
		if (point.count) bar.addClass("is-active");
	}
	const dates = parent.createDiv({ cls: "opal-period-dates" });
	dates.createSpan({ text: daily[0].day });
	dates.createSpan({ text: "UTC" });
	dates.createSpan({ text: daily[days - 1].day });
}

const provinces = new Map([
	["AH", "安徽"], ["BJ", "北京"], ["CQ", "重庆"], ["FJ", "福建"], ["GD", "广东"], ["GS", "甘肃"],
	["GX", "广西"], ["GZ", "贵州"], ["HA", "河南"], ["HB", "湖北"], ["HE", "河北"], ["HI", "海南"],
	["HK", "香港"], ["HL", "黑龙江"], ["HN", "湖南"], ["JL", "吉林"], ["JS", "江苏"], ["JX", "江西"],
	["LN", "辽宁"], ["MO", "澳门"], ["NM", "内蒙古"], ["NX", "宁夏"], ["QH", "青海"], ["SC", "四川"],
	["SD", "山东"], ["SH", "上海"], ["SN", "陕西"], ["SX", "山西"], ["TJ", "天津"], ["TW", "台湾"],
	["XJ", "新疆"], ["XZ", "西藏"], ["YN", "云南"], ["ZJ", "浙江"],
]);

export function visitFields(visit?: Visit): string[] {
	const missing = t("stats.views.unknown");
	const device = visit?.device;
	const region = visit?.region;
	const place = provinces.has(region) ? (getLanguage() === "zh" ? provinces.get(region) : "CN-" + region)
		: t("stats.device.unknown");
	const label = ["desktop", "tablet", "phone"].includes(device) ? device : "unknown";
	return [device ? place : missing, device ? t("stats.device." + label) : missing,
		duration(visit?.activeMs), visit?.progress == null ? missing
			: visit.progress + "%" + (visit.oneScreen ? t("stats.oneScreen") : "")];
}

export function renderVisits(parent: HTMLElement, data: LinkTraceDetail,
	loadOlder: (before: number) => ReturnType<typeof readOlderVisits>): void {
	parent.empty();
	if (!data.recent.length) {
		parent.createDiv({ cls: "opal-detail-empty", text: visitLabel(data.views, null) });
		return;
	}
	const showIp = !!data.olderBefore || data.visits?.some(v => v.ip);
	const labels = ["stats.region", "stats.device", "stats.activeTime", "stats.progress"].map(key => t(key));
	if (showIp) labels.unshift("IP");
	if (data.readingSince !== undefined) {
		const table = parent.createDiv({ cls: "opal-visits-scroll" }).createEl("table", { cls: "opal-visits-table" });
		const header = table.createEl("thead").createEl("tr");
		for (const text of [t("stats.visitTime"), ...labels]) {
			header.createEl("th", { text, attr: { scope: "col" } });
		}
		const body = table.createEl("tbody");
		const append = (date: Date, visit?: Visit) => {
			const row = body.createEl("tr");
			row.createEl("td").createEl("time", {
				text: date.toLocaleString(getLanguage()), attr: { datetime: date.toISOString() },
			});
			if (showIp) row.createEl("td", { cls: "opal-visit-ip", text: visit?.ip ?? "—" });
			for (const text of visitFields(visit)) row.createEl("td", { text });
		};
		data.recent.forEach((date, i) => append(date, data.visits?.[i]));
		let before = data.olderBefore;
		if (!before) return;
		const more = parent.createEl("button", { cls: "opal-visit-more", text: t("stats.older") });
		more.addEventListener("click", async () => {
			if (more.disabled || !before) return;
			more.disabled = true;
			try {
				const page = await loadOlder(before);
				if (!more.isConnected) return;
				for (const { date, visit } of page.entries) append(date, visit);
				before = page.olderBefore;
				if (!before) more.remove();
				else more.setText(t("stats.older"));
			} catch {
				more.setText(t("stats.olderRetry"));
			} finally {
				more.disabled = false;
			}
		});
		return;
	}
	for (const date of data.recent) {
		const row = parent.createDiv({ cls: "opal-share-popover-visit" });
		row.createEl("time", { text: date.toLocaleString(getLanguage()), attr: { datetime: date.toISOString() } });
	}
}
