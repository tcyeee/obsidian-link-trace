import { setIcon, setTooltip } from "obsidian";
import { getLanguage, t } from "../core/i18n";
import type { LinkTraceDetail, StatsDays } from "../analytics/link-trace";
import { periodStats, renderRepublishPrompt, visitLabel } from "../analytics/native-stats";
import { VisitHistory, type LoadHistory } from "../analytics/visitor-groups";
import { compactDuration, renderToday, renderGroups, renderRecords } from "./share-visitors";

export { compactDuration };

const ranges: StatsDays[] = [7, 14, 30];
type Period = NonNullable<ReturnType<typeof periodStats>>;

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

function renderMetrics(parent: HTMLElement, period: Period, data: LinkTraceDetail) {
	const numbers = parent.createDiv({ cls: "opal-trend-numbers" });
	function metric(icon: string, key: string, value: string, note?: string) {
		const item = numbers.createDiv();
		const label = item.createSpan();
		setIcon(label.createSpan(), icon);
		label.createSpan({ text: t(key) });
		item.createEl("strong", { text: value });
		if (note) item.createEl("small", { text: note });
	}
	const { views, visitors, measured, reading: r, daily } = period;
	metric("eye", "stats.periodViews", views.toLocaleString());
	metric("users", "stats.visitors", visitors?.toLocaleString() ?? "—",
		t("popover.stats.measured", { n: measured.toLocaleString() }));
	if (data.readingSince !== undefined) {
		metric("book-open", "stats.endRate", r?.endRate == null ? "—" : Math.round(r.endRate * 100) + "%",
			r?.progressSamples ? r.reachedEnd + " / " + r.progressSamples : "");
		metric("clock", "popover.stats.average", compactDuration(r?.averageMs),
			r?.durationSamples ? t("popover.stats.samples", { n: String(r.durationSamples) }) : "");
		if (data.readingSince) setTooltip(numbers, t("stats.readingSince", { day: data.readingSince }));
		if (r?.short) parent.createDiv({ cls: "opal-period-note", text: t("stats.shortSamples", { n: String(r.short) }) });
		if (views && (!r?.durationSamples || !r?.progressSamples)) parent.createDiv({ cls: "opal-period-note", text: t("stats.readingUnavailable") });
	}
	if (visitors == null) parent.createDiv({ cls: "opal-period-note", text: t("stats.uvUnavailable") });
	renderChart(parent, period);
	const dates = parent.createDiv({ cls: "opal-trend-dates" });
	dates.createSpan({ text: daily[0].day.slice(5) });
	dates.createSpan({ text: t("popover.stats.daily") + " · UTC" });
	dates.createSpan({ text: daily[daily.length - 1].day.slice(5) });
}

export function mountShareStats(
	root: HTMLElement, actions: HTMLElement, refresh: HTMLButtonElement, published: string,
	cached: LinkTraceDetail | undefined, load: () => Promise<LinkTraceDetail | undefined | null>,
	loadOlder: LoadHistory, republish?: () => Promise<void>,
): HTMLElement {
	let data: LinkTraceDetail | undefined | null = cached;
	let history: VisitHistory;
	let todayList: HTMLElement;
	let days: StatsDays = 14;
	let expanded = false, recordsOpen = false, byTime = false;
	let loading = false, failed = false;
	const summary = root.createDiv();
	const todayStatus = root.createDiv({ attr: { role: "status" } });
	const drawer = root.createDiv({ cls: "opal-trend-drawer" });
	const extra = drawer.createDiv();
	const header = extra.createDiv({ cls: "opal-trend-heading" });
	header.createEl("strong", { text: t("stats.title") });
	const tabs = header.createDiv({ cls: "opal-trend-tabs" });
	const metrics = extra.createDiv();
	const status = extra.createDiv({ attr: { role: "status" } });
	const groups = extra.createDiv({ cls: "opal-visitor-groups" });
	const records = extra.createDiv({ cls: "opal-records" });
	const agents = extra.createDiv();
	const total = extra.createDiv({ cls: "opal-trend-total" });
	const views = total.createSpan();
	total.createEl("small", { text: published.slice(0, -3), attr: { title: published } });
	const more = actions.createEl("button", { cls: "clickable-icon opal-trend-more" });
	const label = more.createSpan();
	setIcon(more.createSpan(), "chevron-down");
	const buttons = ranges.map(n => {
		const button = tabs.createEl("button", { cls: "clickable-icon", text: t("popover.stats.days", { days: String(n) }) });
		button.addEventListener("click", () => {
			if (n === days) return;
			days = n;
			recordsOpen = false;
			paintPeriod();
		});
		return button;
	});

	function paintToday() {
		summary.empty();
		const week = periodStats(data, 7);
		if (!week) {
			summary.createDiv({ cls: "opal-period-note", text: t("stats.periodUnavailable") });
			return;
		}
		const today = summary.createDiv({ cls: "opal-today" });
		const left = today.createDiv({ cls: "opal-today-count" });
		left.createDiv({ text: t("popover.stats.today") });
		const count = week.daily[6].count;
		countUp(left.createEl("strong"), count);
		left.createEl("small", { text: t("popover.stats.yesterday", { n: String(week.daily[5].count) }) });
		renderChart(left, week);
		const dates = left.createDiv({ cls: "opal-trend-dates" });
		dates.createSpan({ text: week.daily[0].day.slice(5) });
		dates.createSpan({ text: "UTC", attr: { title: t("popover.stats.timeZone") } });
		dates.createSpan({ text: week.daily[6].day.slice(5) });
		todayList = today.createDiv({ cls: "opal-today-list" });
	}

	function paintTodayList() {
		if (!todayList) return;
		const count = data.daily[data.daily.length - 1].count;
		const entries = history.window(1);
		renderToday(todayList, entries, count, visitLabel(data.views, data.recent[0] ?? null));
		if (entries.length < count && count) {
			todayList.createDiv({ cls: "opal-period-note", text: t("popover.stats.partial", { n: String(entries.length), total: String(count) }) });
		}
	}

	function paintGroups() {
		renderGroups(groups, history.window(days), byTime, recent => {
			byTime = recent;
			paintGroups();
		});
	}

	function paintHistory() {
		status.empty();
		todayStatus.empty();
		const morePages = history.hasMore(expanded ? days : 1);
		const note = expanded ? status : todayStatus;
		if (morePages) {
			if (loading) note.createDiv({ cls: "opal-period-note", text: t("popover.stats.loading") });
			else {
				const retry = note.createEl("button", { cls: "clickable-icon opal-load-history", text: t(failed ? "stats.olderRetry" : "stats.older") });
				retry.addEventListener("click", () => void fetchHistory());
			}
		}
		if (!expanded) return;
		const entries = history.window(days);
		const period = periodStats(data, days);
		if (!morePages && period && entries.length < period.views) {
			status.createDiv({ cls: "opal-period-note", text: t("popover.stats.partial", {
				n: String(entries.length), total: String(period.views),
			}) });
		}
		paintGroups();
		renderRecords(records, entries, recordsOpen, open => { recordsOpen = open; });
	}

	// Stop at the visible window. Cap automatic work on high-traffic pages; the next
	// batch remains available via the same cursor. Ignore stale responses after refresh.
	async function fetchHistory() {
		if (loading) return;
		const snapshot = history;
		loading = true;
		failed = false;
		paintHistory();
		try {
			for (let i = 0; i < 10 && snapshot.hasMore(expanded ? days : 1); i++) {
				await snapshot.next(loadOlder);
				if (history !== snapshot || !root.isConnected) return;
			}
		} catch {
			if (snapshot === history) failed = true;
		} finally {
			if (snapshot === history && root.isConnected) {
				loading = false;
				paintTodayList();
				paintHistory();
			}
		}
	}

	function paintPeriod() {
		buttons.forEach((b, i) => b.setAttr("aria-pressed", String(ranges[i] === days)));
		metrics.empty();
		const period = periodStats(data, days);
		if (period) renderMetrics(metrics, period, data);
		else metrics.createDiv({ cls: "opal-period-note", text: t("stats.periodUnavailable") });
		if (!loading && history.hasMore(expanded ? days : 1)) void fetchHistory();
		else paintHistory();
	}

	function setExpanded(open: boolean) {
		expanded = open;
		recordsOpen = false;
		more.setAttr("aria-expanded", String(open));
		label.setText(t(open ? "popover.stats.collapse" : "popover.stats.more"));
		root.toggleClass("is-expanded", open);
		drawer.inert = !open;
		if (open) paintPeriod();
		else {
			if (history) paintHistory();
			root.scrollTop = 0;
			records.empty();
			groups.empty();
		}
	}

	function paint() {
		more.hidden = !data;
		summary.empty();
		todayList = undefined;
		todayStatus.empty();
		loading = failed = recordsOpen = false;
		history = data ? new VisitHistory(data) : undefined;
		if (!data) {
			setExpanded(false);
			if (data === undefined) renderRepublishPrompt(summary, republish);
			else summary.createDiv({ cls: "opal-period-note", text: t("stats.loadError") });
			return;
		}
		views.setText(t("stats.detail.totalViews") + " · " + data.views.toLocaleString());
		paintToday();
		paintTodayList();
		if (expanded) paintPeriod();
		else if (history.hasMore(1)) void fetchHistory();
	}

	async function reload() {
		if (refresh.disabled) return;
		refresh.disabled = true;
		const next = await load();
		if (!root.isConnected) return;
		refresh.disabled = false;
		if (data && next && JSON.stringify(data) === JSON.stringify(next)) return;
		data = next;
		paint();
	}
	refresh.addEventListener("click", () => void reload());
	more.addEventListener("click", () => setExpanded(!expanded));
	setExpanded(false);
	more.hidden = !data;
	if (data) paint();
	else summary.createDiv({ cls: "opal-period-note", text: t("popover.stats.loading") });
	void reload();
	return agents;
}
