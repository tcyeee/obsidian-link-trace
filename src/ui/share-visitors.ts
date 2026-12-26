import { setIcon, setTooltip } from "obsidian";
import { getLanguage, t } from "../core/i18n";
import { visitFields, visitLabel } from "../analytics/native-stats";
import { groupVisits, visitorKey, type VisitEntry } from "../analytics/visitor-groups";

export function compactDuration(ms?: number | null): string {
	if (ms == null) return t("stats.views.unknown");
	const seconds = Math.round(ms / 1000);
	return seconds < 60 ? seconds + "″" : Math.floor(seconds / 60) + "′" + String(seconds % 60).padStart(2, "0") + "″";
}

function stamp(date: Date): string {
	return date.toLocaleString(getLanguage(), {
		month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
	});
}

// Stable visual hints across ranges and sort orders. Never expose the browser key in the DOM.
function identity(row: HTMLElement, { visit }: VisitEntry) {
	const key = visitorKey(visit);
	const name = row.createDiv({ cls: "opal-identity" });
	const badge = name.createSpan({ cls: "opal-avatar" });
	if (key) {
		let hash = 0;
		for (const c of key) hash = (Math.imul(hash, 31) + c.charCodeAt(0)) >>> 0;
		const icons = ["flower", "diamond", "triangle", "hexagon", "clover", "star", "asterisk", "shapes"];
		row.addClass("opal-hue-" + hash % 7);
		setIcon(badge, icons[(hash >>> 8) % icons.length]);
		badge.toggleClass("is-inferred", !visit.visitorKey);
		setTooltip(badge, t(visit.visitorKey ? "popover.stats.groupHint" : "popover.stats.grouping"));
	} else setIcon(badge, "help-circle");

	const text = name.createDiv();
	const ip = text.createDiv({ cls: "opal-visit-ip", text: visit?.ip ?? t("popover.stats.noIp") });
	if (visit?.ip) setTooltip(ip, visit.ip);
	const [region, device] = visitFields(visit);
	if (visit?.device) {
		const meta = text.createDiv({ cls: "opal-meta" });
		const icon = visit.device === "desktop" ? "monitor" : visit.device === "phone" ? "smartphone"
			: visit.device === "tablet" ? "tablet" : "help-circle";
		setIcon(meta.createSpan(), icon);
		meta.createSpan({ text: [device, region, key && !visit.visitorKey ? t("popover.stats.guess") : ""].filter(Boolean).join(" · ") });
	}
}

function renderTime(row: HTMLElement, date: Date) {
	const time = row.createEl("time", { text: visitLabel(1, date), attr: { datetime: date.toISOString() } });
	setTooltip(time, date.toLocaleString(getLanguage()));
}

export function renderToday(parent: HTMLElement, entries: VisitEntry[], count: number, lastVisit: string) {
	parent.empty();
	const groups = groupVisits(entries);
	const heading = parent.createDiv({ cls: "opal-trend-heading" });
	if (!groups.length) {
		heading.createEl("strong", { text: t("stats.list.recent") });
		for (const entry of entries.slice(0, 3)) {
			const row = parent.createDiv({ cls: "opal-today-row" });
			identity(row, entry);
			renderTime(row, entry.date);
			row.createSpan({ text: compactDuration(entry.visit?.activeMs) });
		}
		parent.createDiv({ cls: "opal-period-note", text: count ? t("popover.stats.unavailable") : lastVisit });
		return;
	}
	heading.createEl("strong", { text: t("popover.stats.todayGroups", { n: String(groups.length) }) });
	heading.createEl("small", { text: t("stats.list.recent") });
	for (const group of groups.slice(0, 3)) {
		const row = parent.createDiv({ cls: "opal-today-row" });
		const first = group.entries[0];
		identity(row, first);
		renderTime(row, first.date);
		const qty = row.createSpan({ text: group.entries.length + " " + t("stats.card.unit.views") });
		qty.toggleClass("is-repeat", group.entries.length > 1);
	}
	if (groups.length > 3) parent.createDiv({ cls: "opal-period-note", text: t("popover.stats.moreToday", { n: String(groups.length - 3) }) });
}

export function renderGroups(parent: HTMLElement, entries: VisitEntry[], byTime: boolean, sort: (recent: boolean) => void) {
	parent.empty();
	const groups = groupVisits(entries);
	if (!groups.length) return;
	const title = parent.createDiv({ cls: "opal-trend-heading" });
	title.createEl("strong", { text: t("popover.stats.groups", { n: String(groups.length) }) });
	title.createEl("small", { text: t("popover.stats.repeats", { n: String(groups.filter(g => g.entries.length > 1).length) }) });
	const labels = parent.createDiv({ cls: "opal-group-row opal-columns" });
	labels.createSpan({ text: "IP / " + t("stats.device") });
	for (const recent of [true, false]) {
		const b = labels.createEl("button", { cls: "clickable-icon", text: t(recent ? "stats.list.recent" : "popover.stats.count"),
			attr: { "aria-pressed": String(recent === byTime) } });
		if (recent === byTime) setIcon(b.createSpan(), "chevron-down");
		b.addEventListener("click", () => sort(recent));
	}
	labels.createSpan({ text: t("popover.stats.totalTime") });
	if (!byTime) groups.sort((a, b) => b.entries.length - a.entries.length);
	for (const group of groups) {
		const row = parent.createDiv({ cls: "opal-group-row" });
		const list = group.entries;
		identity(row, list[0]);
		row.createEl("time", { text: stamp(list[0].date) });
		const dots = row.createDiv({ cls: "opal-visit-dots" });
		dots.toggleClass("is-inferred", group.inferred);
		if (list.length > 8) dots.createSpan({ text: "…" });
		for (const entry of list.slice(0, 8).reverse()) {
			const dot = dots.createSpan({ cls: "opal-dot" });
			setTooltip(dot, [stamp(entry.date), entry.visit.ip, ...visitFields(entry.visit)].filter(Boolean).join(" · "));
		}
		dots.createEl("strong", { text: String(list.length) });
		const samples = list.filter(e => e.visit.activeMs != null);
		const total = row.createSpan({ text: compactDuration(samples.length ? samples.reduce((s, e) => s + e.visit.activeMs, 0) : null) });
		setTooltip(total, t("popover.stats.samples", { n: String(samples.length) }));
	}
	parent.createDiv({ cls: "opal-period-note", text: t("popover.stats.grouping") });
}

function renderEntry(parent: HTMLElement, entry: VisitEntry) {
	const { date, visit } = entry;
	const row = parent.createDiv({ cls: "opal-record-row" });
	identity(row, entry);
	row.createEl("time", { text: stamp(date), attr: { datetime: date.toISOString() } });
	row.createSpan({ text: compactDuration(visit?.activeMs) });
	const progress = row.createDiv({ cls: "opal-progress" });
	const track = progress.createDiv({ cls: "opal-trend-track" });
	if (visit?.progress != null) {
		track.setCssProps({ "--opal-progress": visit.progress + "%" });
		track.createSpan();
	}
	progress.createSpan({ text: visit?.progress == null ? "—" : visit.progress + "%" });
	setTooltip(progress, [date.toLocaleString(getLanguage()), ...visitFields(visit)].join(" · "));
}

const preview = 5;

/** A separate disclosure; don't build the potentially long tail until requested. */
export function renderRecords(parent: HTMLElement, entries: VisitEntry[], open: boolean, onChange: (open: boolean) => void) {
	parent.empty();
	if (!entries.length) return;
	const title = parent.createDiv({ cls: "opal-trend-heading" });
	title.createEl("strong", { text: t("popover.stats.records") });
	const caption = title.createEl("small");
	title.createEl("small", { text: t("popover.stats.local") });
	const labels = parent.createDiv({ cls: "opal-record-row opal-columns" });
	for (const label of ["IP / " + t("stats.device"), t("stats.visitTime"), t("stats.activeTime"), t("stats.progress")]) {
		labels.createSpan({ text: label });
	}
	for (const entry of entries.slice(0, preview)) renderEntry(parent, entry);
	const n = entries.length;
	caption.setText(t("popover.stats.all", { n: String(n) }));
	if (n <= preview) return;
	const rest = parent.createDiv();
	const button = parent.createEl("button", { cls: "clickable-icon opal-record-toggle" });
	const label = button.createSpan();
	setIcon(button.createSpan(), "chevron-down");
	function setOpen(value: boolean) {
		open = value;
		rest.hidden = !open;
		if (open && !rest.childElementCount) for (const entry of entries.slice(preview)) renderEntry(rest, entry);
		caption.setText(t(open ? "popover.stats.all" : "popover.stats.preview", { n: String(n) }));
		button.setAttr("aria-expanded", String(open));
		label.setText(t(open ? "popover.stats.less" : "popover.stats.older", { n: String(n - preview) }));
	}
	button.addEventListener("click", () => {
		setOpen(!open);
		onChange(open);
		if (!open) title.scrollIntoView({ block: "start" });
	});
	setOpen(open);
}
