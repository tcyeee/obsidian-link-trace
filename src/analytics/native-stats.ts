import { getLanguage, t } from "../core/i18n";
import type { StatsRow } from "./analytics";
import type { LinkTraceDetail, StatsDays } from "./link-trace";

export type ListMode = "views" | "recent" | "zero";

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
	return { daily, views, measured, visitors: valid ? uv : null };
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

export function renderVisits(parent: HTMLElement, data: LinkTraceDetail): void {
	parent.empty();
	if (!data.recent.length) {
		parent.createDiv({ cls: "opal-detail-empty", text: visitLabel(data.views, null) });
	}
	for (const date of data.recent) {
		const row = parent.createDiv({ cls: "opal-share-popover-visit" });
		row.createEl("time", { text: date.toLocaleString(), attr: { datetime: date.toISOString() } });
	}
}
