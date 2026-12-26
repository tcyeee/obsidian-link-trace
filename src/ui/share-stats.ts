import { setIcon, setTooltip } from "obsidian";
import { getLanguage, t } from "../core/i18n";
import type { LinkTraceDetail, StatsDays } from "../analytics/link-trace";
import { periodStats, renderRepublishPrompt, visitFields, visitLabel } from "../analytics/native-stats";

const ranges: StatsDays[] = [7, 14, 30];
type Period = NonNullable<ReturnType<typeof periodStats>>;

export function compactDuration(ms?: number | null): string {
	if (ms == null) return t("stats.views.unknown");
	const seconds = Math.round(ms / 1000);
	return seconds < 60 ? `${seconds}″` : `${Math.floor(seconds / 60)}′${String(seconds % 60).padStart(2, "0")}″`;
}

function countUp(node: HTMLElement, value: number | null, previous?: number | null) {
	if (value == null) {
		node.setText(t("stats.views.unknown"));
		return;
	}
	const format = new Intl.NumberFormat(getLanguage());
	const from = previous ?? 0;
	const win = node.ownerDocument.defaultView;
	if (!win || from === value || win.matchMedia("(prefers-reduced-motion: reduce)").matches) {
		node.setText(format.format(value));
		return;
	}
	const start = win.performance.now();
	const tick = (now: number) => {
		if (!node.isConnected) return;
		const progress = Math.min(1, Math.max(0, now - start) / 550);
		node.setText(format.format(Math.round(value + (from - value) * (1 - progress) ** 3)));
		if (progress < 1) win.requestAnimationFrame(tick);
	};
	win.requestAnimationFrame(tick);
}

function renderChart(parent: HTMLElement, period: Period) {
	const { daily } = period;
	const max = Math.max(1, ...daily.map(p => p.count));
	const chart = parent.createDiv({ cls: "opal-trend-chart", attr: {
		tabindex: "0", role: "slider", "aria-label": t("popover.stats.daily"),
		"aria-valuemin": "1", "aria-valuemax": String(daily.length),
	} });
	const label = (i: number) => daily[i].day.slice(5) + " UTC · " + t("stats.viewsCount", {
		count: daily[i].count.toLocaleString(),
	});
	const columns = daily.map((point, i) => {
		const slot = chart.createDiv({ cls: "opal-trend-slot" });
		slot.toggleClass("is-peak", point.count === max);
		slot.toggleClass("is-zero", !point.count);
		slot.setCssProps({
			"--opal-height": 100 * point.count / max + "%",
			"--opal-delay": 350 * i / daily.length + "ms",
		});
		slot.createSpan();
		slot.addEventListener("pointerenter", () => select(i));
		return slot;
	});
	const tip = chart.createDiv({ cls: "opal-trend-tip", attr: { "aria-hidden": "true" } });
	let index = daily.length - 1;
	function select(i: number, show = true) {
		columns[index].removeClass("is-selected");
		index = Math.min(columns.length - 1, Math.max(0, i));
		chart.setAttr("aria-valuenow", index + 1);
		chart.setAttr("aria-valuetext", label(index));
		chart.toggleClass("is-inspecting", show);
		if (!show) return;
		columns[index].addClass("is-selected");
		tip.setText(label(index));
		tip.setCssProps({ "--opal-x": (index + 0.5) * 100 / daily.length + "%" });
	}
	select(index, false);
	chart.addEventListener("pointerleave", () => select(index, false));
	chart.addEventListener("blur", () => select(index, false));
	chart.addEventListener("focus", () => select(index));
	chart.addEventListener("keydown", e => {
		if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
			e.preventDefault();
			select(index + (e.key === "ArrowRight" ? 1 : -1));
		}
	});
}

function renderNumbers(parent: HTMLElement, period: Period, previous: Period | null) {
	const numbers = parent.createDiv({ cls: "opal-trend-numbers" });
	for (const [key, icon, metric] of [
		["stats.periodViews", "eye", "views"], ["stats.visitors", "users", "visitors"],
	] as const) {
		const item = numbers.createDiv();
		const value = item.createEl("strong");
		countUp(value, period[metric], previous?.[metric]);
		const label = item.createSpan();
		setIcon(label.createSpan(), icon);
		label.createSpan({ text: t(key) });
	}
	if (period.visitors == null) {
		parent.createDiv({ cls: "opal-period-note", text: t("stats.uvUnavailable") });
	} else if (period.measured < period.views) {
		parent.createDiv({ cls: "opal-period-note", text: t("popover.stats.measured", { n: period.measured.toLocaleString() }) });
	}
}

function renderReading(parent: HTMLElement, data: LinkTraceDetail, period: Period) {
	if (data.readingSince === undefined) return;
	const r = period.reading;
	const row = parent.createDiv({ cls: "opal-trend-reading" });
	const rate = row.createDiv({ cls: "opal-trend-rate" });
	const meter = rate.createDiv({ cls: "opal-trend-ring" });
	if (r?.endRate != null) {
		const svg = meter.createSvg("svg", { attr: { viewBox: "0 0 50 50", "aria-hidden": "true" } });
		const circle = { cx: 25, cy: 25, r: 21, pathLength: 100 };
		svg.createSvg("circle", { attr: circle });
		svg.createSvg("circle", { cls: "opal-trend-arc", attr: {
			...circle, "stroke-dasharray": 100, "stroke-dashoffset": 100 * (1 - r.endRate),
		} });
	}
	meter.createEl("strong", { text: r?.endRate == null ? "—" : r.endRate.toLocaleString(getLanguage(), { style: "percent" }) });
	const end = rate.createDiv();
	end.createDiv({ text: t("stats.endRate") });
	if (r?.progressSamples) end.createEl("small", { text: `${r.reachedEnd} / ${r.progressSamples}` });
	const average = row.createDiv();
	average.createEl("strong", { text: compactDuration(r?.averageMs) });
	average.createSpan({ text: t("popover.stats.average") });
	if (r?.durationSamples) average.createEl("small", { text: t("popover.stats.samples", { n: String(r.durationSamples) }) });
	if (data.readingSince) setTooltip(row, t("stats.readingSince", { day: data.readingSince }));
	if (r?.short) parent.createDiv({ cls: "opal-period-note", text: t("stats.shortSamples", { n: String(r.short) }) });
	if (period.views && (!r?.durationSamples || !r?.progressSamples)) {
		parent.createDiv({ cls: "opal-period-note", text: t("stats.readingUnavailable") });
	}
}

function renderRecent(parent: HTMLElement, data: LinkTraceDetail) {
	if (!data.recent.length) return;
	const heading = parent.createDiv({ cls: "opal-trend-heading" });
	heading.createEl("strong", { text: t("popover.stats.recent", { n: String(data.recent.length), days: String(data.daily.length) }) });
	heading.createEl("small", { text: t("popover.stats.local") });
	const format = new Intl.DateTimeFormat(getLanguage(), {
		month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
	});
	for (const [i, date] of data.recent.entries()) {
		const visit = data.visits?.[i];
		const [region, device, duration, progress] = visitFields(visit);
		const row = parent.createDiv({ cls: "opal-trend-entry" });
		row.setCssProps({ "--opal-delay": i * 55 + "ms" });
		const stamp = { text: format.format(date), attr: { datetime: date.toISOString() } };
		if (data.readingSince === undefined) {
			row.createEl("time", stamp);
			continue;
		}
		const description = [date.toLocaleString(getLanguage()), visit?.ip, region, device, duration, progress].filter(Boolean).join(" · ");
		setTooltip(row, description);
		const icon = visit?.device === "desktop" ? "monitor" : visit?.device === "phone" ? "smartphone"
			: visit?.device === "tablet" ? "tablet" : "help-circle";
		setIcon(row.createSpan({ attr: { "aria-label": device } }), icon);
		const place = row.createDiv({ text: region });
		place.createEl("time", stamp);
		row.createSpan({ text: compactDuration(visit?.activeMs) });
		const track = row.createDiv({ cls: "opal-trend-track" });
		if (visit?.progress != null) {
			track.setCssProps({ "--opal-progress": visit.progress + "%" });
			track.createSpan();
		} else track.addClass("is-missing");
		row.createSpan({ text: visit?.progress == null ? "—" : visit.progress + "%" });
		if (visit?.ip) row.createDiv({ cls: "opal-visit-ip", text: visit.ip });
		if (visit?.oneScreen) row.createEl("small", { text: t("stats.oneScreen") });
	}
}

/** Keep the period controls and the footer mounted through refreshes and range changes. */
export function mountShareStats(
	root: HTMLElement, actions: HTMLElement, published: string, cached: LinkTraceDetail | undefined,
	load: () => Promise<LinkTraceDetail | undefined | null>,
	republish?: () => Promise<void>,
): void {
	let data: LinkTraceDetail | undefined | null = cached;
	let days: StatsDays = 14;
	let expanded = false;
	let previous: Period | null = null;
	const header = root.createDiv({ cls: "opal-trend-header" });
	const last = header.createDiv();
	setIcon(last.createSpan(), "history");
	const time = last.createSpan({ text: "…" });
	header.createSpan({ text: t("stats.period", { days: "14" }) });
	const tabs = header.createDiv({ cls: "opal-trend-tabs" });
	const summary = root.createDiv();
	const drawer = root.createDiv({ cls: "opal-trend-drawer" });
	const extra = drawer.createDiv();
	const metrics = extra.createDiv();
	const records = extra.createDiv();
	const total = extra.createDiv({ cls: "opal-trend-total" });
	const views = total.createSpan();
	total.createEl("small", { text: published.slice(0, -3), attr: { title: published } });
	const refresh = total.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("stats.refresh") } });
	setIcon(refresh, "refresh-cw");
	setTooltip(refresh, t("stats.refresh"));
	const more = actions.createEl("button", { cls: "clickable-icon opal-trend-more" });
	const label = more.createSpan();
	setIcon(more.createSpan(), "chevron-down");
	const buttons = ranges.map(n => {
		const button = tabs.createEl("button", { cls: "clickable-icon", text: t("popover.stats.days", { days: String(n) }) });
		button.addEventListener("click", () => {
			if (n === days) return;
			days = n;
			paintPeriod();
		});
		return button;
	});

	function paintPeriod() {
		summary.empty();
		metrics.empty();
		buttons.forEach((button, i) => button.setAttr("aria-pressed", String(days === ranges[i])));
		tabs.setCssProps({ "--opal-index": String(ranges.indexOf(days)) });
		const period = data && periodStats(data, days);
		if (!period) {
			summary.createDiv({ cls: "opal-period-note", text: t("stats.periodUnavailable") });
			return;
		}
		renderChart(summary, period);
		renderNumbers(summary, period, previous);
		previous = period;
		const dates = metrics.createDiv({ cls: "opal-trend-dates" });
		dates.createSpan({ text: period.daily[0].day.slice(5) });
		dates.createSpan({ text: t("popover.stats.daily") + " · UTC" });
		dates.createSpan({ text: period.daily[days - 1].day.slice(5) });
		renderReading(metrics, data, period);
	}

	function setExpanded(open: boolean) {
		expanded = open;
		root.toggleClass("is-expanded", open);
		drawer.inert = tabs.inert = !open;
		more.setAttr("aria-expanded", String(open));
		label.setText(t(open ? "popover.stats.collapse" : "popover.stats.more"));
		if (!open) {
			root.scrollTop = 0;
			if (days !== 14) {
				days = 14;
				paintPeriod();
			}
		}
	}

	function paint() {
		more.hidden = !data;
		header.hidden = !data;
		summary.toggleClass("opal-trend-error", data === null);
		if (!data) {
			setExpanded(false);
			previous = null;
			summary.empty();
			if (data === undefined) {
				renderRepublishPrompt(summary, republish);
			} else {
				summary.createSpan({ text: t("stats.loadError") });
				summary.appendChild(refresh);
			}
			return;
		}
		total.appendChild(refresh);
		const latest = visitLabel(data.views, data.recent[0] ?? null);
		time.setText(latest);
		last.setAttr("aria-label", data.recent.length ? t("stats.lastVisit", { time: latest }) : latest);
		last.title = data.recent.length ? t("stats.lastVisit", { time: data.recent[0].toLocaleString(getLanguage()) }) : latest;
		views.setText(t("stats.detail.totalViews") + " · " + data.views.toLocaleString());
		paintPeriod();
		records.empty();
		renderRecent(records, data);
	}

	async function reload() {
		if (refresh.disabled) return;
		refresh.disabled = true;
		const next = await load();
		if (!root.isConnected) return;
		refresh.disabled = false;
		// Do not replay the entrance or interrupt keyboard/hover inspection on a cache hit.
		if (data && next && JSON.stringify(data) === JSON.stringify(next)) return;
		data = next;
		paint();
	}
	refresh.addEventListener("click", () => void reload());
	more.addEventListener("click", () => setExpanded(!expanded));
	setExpanded(false);
	more.hidden = !data;
	if (data) paint();
	void reload();
}
