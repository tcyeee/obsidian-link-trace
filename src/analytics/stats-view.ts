import { ItemView, WorkspaceLeaf, TFile, debounce, setIcon, setTooltip } from "obsidian";
import type { App } from "obsidian";
import type ShareOnlinePlugin from "../../main";
import { t } from "../core/i18n";
import {
	extractPathname,
	canReadAnalytics,
	buildStatsRows,
	type PublishedPage,
	type PageSummary,
	type StatsRow,
} from "./analytics";
import { publishedRows, visitLabel, type ListMode } from "./native-stats";
import { readSummaries } from "./link-trace";
import { fetchAllPathHits } from "./analytics-client";
import { StatsDetailModal } from "./stats-detail-modal";
import { isPublishedFrontmatter, isUnpublishedVisibleFrontmatter } from "../core/share-status";
import type { Orphan, LedgerEntry } from "../publish/ledger";
import { makeUniquePrefixStripper } from "../publish/exporter";

export const VIEW_TYPE_SHARE_STATS = "share-stats-view";

/**
 * Frontmatter key an unpublished page's view count is frozen into, once known
 * (see {@link ShareStatsView.cacheUnpublishedViews}). A taken-down page's traffic
 * can't change again, so caching it avoids re-querying GoatCounter forever.
 */
const SHARE_VIEWS_CACHE_KEY = "share_views_cached";

/** Format a timestamp as a local date, e.g. "2026-06-15"; null → em dash. */
function formatDate(ms: number | null): string {
	if (ms == null) return t("stats.views.unknown");
	const d = new Date(ms);
	if (isNaN(d.getTime())) return t("stats.views.unknown");
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Scan every Markdown note for one matching `share_link` record, keyed by a
 * frontmatter predicate. Shared by {@link collectPublishedPages} (currently-live
 * pages) and {@link collectUnpublishedPages} (taken-down but not hidden pages).
 *
 * `titleFor` strips the unique-note timestamp prefix when the compatibility
 * toggle is on, matching the title shown on the exported page itself; pass
 * the identity function (the default) to keep the raw basename.
 */
function collectPages(
	app: App,
	predicate: (fm: Record<string, unknown> | null | undefined) => boolean,
	titleFor: (name: string) => string
): PublishedPage[] {
	const pages: PublishedPage[] = [];
	for (const file of app.vault.getMarkdownFiles()) {
		const fm = app.metadataCache.getFileCache(file)?.frontmatter;
		if (!predicate(fm)) continue;
		const shareLink = fm?.["share_link"] as string;
		const path = extractPathname(shareLink);
		if (!path) continue;
		const shareTime = fm?.["share_time"] as unknown;
		const parsed = typeof shareTime === "string" ? Date.parse(shareTime) : NaN;
		const cachedViewsRaw: unknown = fm?.[SHARE_VIEWS_CACHE_KEY];
		pages.push({
			path,
			title: titleFor(file.basename),
			shareLink,
			publishedAt: isNaN(parsed) ? null : parsed,
			filePath: file.path,
			cachedViews: typeof cachedViewsRaw === "number" ? cachedViewsRaw : undefined,
		});
	}
	return pages;
}

/**
 * Every currently-live published page (main notes and sub-notes alike) — the
 * canonical local record of what this plugin has published. Pages with zero
 * views still show up here; GoatCounter only knows the visited ones.
 */
export function collectPublishedPages(
	app: App,
	titleFor: (name: string) => string = (n) => n
): PublishedPage[] {
	return collectPages(app, isPublishedFrontmatter, titleFor);
}

/**
 * Every taken-down page that hasn't been hidden — shown in the stats page's
 * "unpublished" section so it can be republished (reusing the same address)
 * or hidden from that list. `share_link` survives an unpublish so it stays
 * joinable with GoatCounter's historical hit counts even after takedown.
 */
export function collectUnpublishedPages(
	app: App,
	titleFor: (name: string) => string = (n) => n
): PublishedPage[] {
	return collectPages(app, isUnpublishedVisibleFrontmatter, titleFor);
}

/**
 * A dedicated tab listing every published share page and its cumulative views.
 * The page list comes from local frontmatter; statistics come from a single
 * bulk call, joined by full URL for Link Trace or pathname for GoatCounter.
 */
const UNPUBLISHED_PAGE_SIZE = 20;

export class ShareStatsView extends ItemView {
	private loading = false;
	/** UI-only: whether the "unpublished" section's list is expanded. Resets on reopen. */
	private unpublishedExpanded = true;
	/**
	 * How many unpublished rows to render before showing a "load more" row.
	 * Defaults to the first page rather than the full (potentially hundreds-
	 * long) take-down history — painting all of it (icons, hover overlays,
	 * etc.) up front isn't worth the cost. Grows by {@link UNPUBLISHED_PAGE_SIZE}
	 * per click and persists across repaints (refreshList/render) so expanding
	 * doesn't reset on every poll.
	 */
	private unpublishedVisibleCount = UNPUBLISHED_PAGE_SIZE;

	// Header slots painted once by a full render() and reused by the cheap
	// refreshList() repaint, plus the last-known view-count fetch it repaints
	// with (view counts don't need to be live — see refreshList()).
	private cardsEl: HTMLElement | null = null;
	private bodyEl: HTMLElement | null = null;
	private listMode: ListMode = "views";
	private lastHitsMap: ReadonlyMap<string, number | PageSummary> = new Map();
	private lastCountsAvailable = false;
	private lastConfigured = false;

	constructor(leaf: WorkspaceLeaf, private plugin: ShareOnlinePlugin) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_TYPE_SHARE_STATS;
	}

	getDisplayText(): string {
		return t("stats.title");
	}

	getIcon(): string {
		return "bar-chart-3";
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("opal-stats-view");
		await this.render();

		// A leaf tabbed behind another one stays mounted (onClose only fires when
		// the leaf itself closes), so this keeps the page list correct in the
		// background too — by the time the user clicks over to this tab it's
		// already up to date, not just refreshed on becoming visible. Scoped to
		// notes that carry (or carried) a share_link so editing unrelated notes
		// doesn't trigger a rescan; debounced to coalesce a multi-note publish.
		const debouncedRefreshList = debounce(() => void this.refreshList(), 300, true);
		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
				if (typeof fm?.["share_link"] !== "string" || !fm["share_link"]) return;
				debouncedRefreshList();
			})
		);
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}

	/**
	 * Re-run the full scan + GoatCounter fetch and repaint. Only triggered by
	 * an explicit ask for fresh counts — the manual refresh button, or opening/
	 * revealing the tab. Publish-state changes (publish, unpublish, hide,
	 * republish) never call this: they go through {@link refreshList} instead,
	 * so those actions update silently with no skeleton flash.
	 */
	async refresh(): Promise<void> {
		await this.render();
	}

	/**
	 * Cheap re-scan: rebuilds the page list from frontmatter and repaints using
	 * the last-known view counts, with no network call. This is what keeps
	 * "which notes are currently shared" instant — view-count freshness isn't
	 * time-sensitive the way list membership is, so it's left to {@link render}.
	 * No-ops until a full render has painted the header once, and while one is
	 * in flight (it will produce a fresher repaint on its own shortly).
	 */
	async refreshList(): Promise<void> {
		if (this.loading || !this.cardsEl || !this.bodyEl) return;
		const titleFor = await makeUniquePrefixStripper(this.app, this.plugin.settings.stripUniquePrefix);
		const pages = collectPublishedPages(this.app, titleFor);
		const unpublishedPages = collectUnpublishedPages(this.app, titleFor);
		this.paintList(pages, unpublishedPages, this.lastHitsMap, this.lastCountsAvailable, this.lastConfigured);
	}

	/**
	 * Rebuild the view. Re-entrancy guarded. The header/cards/refresh-button
	 * shell is built only once — every later call (manual refresh, or the
	 * plugin re-fetching counts after a publish/unpublish) is a *regional*
	 * refresh: it leaves that shell alone and shows a skeleton in just the
	 * body while the network fetch is in flight, instead of blanking the
	 * whole tab back to a bare "loading" line.
	 */
	private async render(): Promise<void> {
		if (this.loading) return;
		this.loading = true;

		const root = this.contentEl;
		const firstPaint = !this.cardsEl || !this.bodyEl;

		if (firstPaint) {
			root.empty();

			// ── Header: title + summary slot + refresh ──
			const header = root.createDiv({ cls: "opal-stats-header" });
			const headLeft = header.createDiv({ cls: "opal-stats-headleft" });
			const titleRow = headLeft.createDiv({ cls: "opal-stats-titlerow" });
			const titleIcon = titleRow.createDiv({ cls: "opal-stats-titleicon" });
			setIcon(titleIcon, "bar-chart-3");
			titleRow.createSpan({ cls: "opal-stats-title", text: t("stats.title") });
			this.cardsEl = headLeft.createDiv({ cls: "opal-stats-cards" });

			const refreshBtn = header.createDiv({ cls: "opal-stats-refresh" });
			setIcon(refreshBtn, "refresh-cw");
			setTooltip(refreshBtn, t("stats.refresh"));
			refreshBtn.addEventListener("click", () => void this.render());

			this.bodyEl = root.createDiv({ cls: "opal-stats-body" });
		}

		const cardsEl = this.cardsEl;
		const body = this.bodyEl;
		if (!cardsEl || !body) return;

		this.renderSkeleton(body);

		try {
			const titleFor = await makeUniquePrefixStripper(
				this.app,
				this.plugin.settings.stripUniquePrefix
			);
			const pages = collectPublishedPages(this.app, titleFor);
			const unpublishedPages = collectUnpublishedPages(this.app, titleFor);
			const configured = canReadAnalytics(this.plugin.settings);
			const { settings } = this.plugin;
			const hits = !configured ? null : settings.analyticsProvider === "link-trace"
				? await readSummaries(this.app.secretStorage, [...pages, ...unpublishedPages].map(p => p.shareLink))
				: await fetchAllPathHits(settings);
			const countsAvailable = hits !== null;
			const hitsMap = hits ?? new Map<string, number>();
			this.lastHitsMap = hitsMap;
			this.lastCountsAvailable = countsAvailable;
			this.lastConfigured = configured;

			this.paintList(pages, unpublishedPages, hitsMap, countsAvailable, configured);
		} catch (err: unknown) {
			body.empty();
			body.createDiv({ cls: "opal-stats-notice", text: t("stats.fetchFailed") });
			console.error(err);
		} finally {
			this.loading = false;
		}
	}

	/**
	 * Body-region placeholder shown while a full render() is in flight: a
	 * handful of shimmering rows sized to roughly match whatever was already
	 * there, so a refresh keeps its footprint instead of collapsing to a
	 * single "loading" line.
	 */
	private renderSkeleton(body: HTMLElement): void {
		const previousRows = body.querySelectorAll(".opal-stats-item").length;
		const rows = previousRows > 0 ? Math.min(previousRows, 8) : 3;
		body.empty();
		const wrap = body.createDiv({ cls: "opal-stats-skeleton" });
		for (let i = 0; i < rows; i++) {
			const card = wrap.createDiv({ cls: "opal-stats-skeleton-card" });
			card.createDiv({ cls: "opal-stats-skeleton-line opal-stats-skeleton-line--title" });
			card.createDiv({ cls: "opal-stats-skeleton-line opal-stats-skeleton-line--meta" });
		}
	}

	/** Join pages + hit counts into rows and paint cards/list/unpublished section into the cached header/body elements. */
	private paintList(
		pages: PublishedPage[],
		unpublishedPages: PublishedPage[],
		hitsMap: ReadonlyMap<string, number | PageSummary>,
		countsAvailable: boolean,
		configured: boolean
	): void {
		const cardsEl = this.cardsEl;
		const body = this.bodyEl;
		if (!cardsEl || !body) return;

		const native = this.plugin.settings.analyticsProvider === "link-trace";
		const rows = buildStatsRows(pages, hitsMap, native);
		const unpublishedRows = buildStatsRows(unpublishedPages, hitsMap, native);
		const totalViews = countsAvailable && !rows.some(row => row.untracked)
			? rows.reduce((sum, r) => sum + r.views, 0) : null;

		// A taken-down page's view count is frozen the first time it's known —
		// write it into frontmatter so later renders never re-query it.
		if (!native && countsAvailable) void this.cacheUnpublishedViews(unpublishedRows);

		// Header stat cards: page count + total views (— when counts unavailable).
		this.renderCards(cardsEl, pages.length, totalViews);

		body.empty();

		// A line explaining missing counts (unconfigured vs. fetch failure).
		if (!configured) {
			body.createDiv({ cls: "opal-stats-notice", text: t("stats.notConfigured") });
		} else if (!countsAvailable || rows.some(row => row.untracked)) {
			body.createDiv({ cls: "opal-stats-notice", text: t(countsAvailable ? "stats.noData" : "stats.fetchFailed") });
		}

		if (rows.length === 0 && unpublishedRows.length === 0) {
			body.createDiv({ cls: "opal-stats-empty", text: t("stats.empty") });
			return;
		}

		if (rows.length > 0) {
			if (native && countsAvailable) {
				this.renderPublishedFilters(body, rows);
			} else {
				this.renderListHeader(body, t("stats.list.title"), rows.length);
				this.renderList(body, rows, countsAvailable);
			}
		}

		if (unpublishedRows.length > 0) {
			this.renderUnpublishedSection(body, unpublishedRows, countsAvailable);
		}

		// "Ghost pages": live on OSS per the ledger, but the note no longer says so.
		const orphans = this.plugin.detectOrphans();
		if (orphans.length > 0) this.renderOrphanSection(body, orphans);
	}

	/**
	 * The "orphaned pages" section: pages the plugin uploaded that the vault has
	 * since lost track of (a Cmd+Z right after publish, a Sync conflict, a
	 * deleted note). Each row offers "recover" — write the publish frontmatter
	 * back from the ledger — and "take down" — delete it from OSS. Actions are
	 * always visible here (not hover-gated); this is a state that wants
	 * attention.
	 */
	private renderOrphanSection(parent: HTMLElement, orphans: Orphan[]): void {
		const header = parent.createDiv({ cls: "opal-stats-listheader" });
		header.createDiv({
			cls: "opal-stats-listtitle opal-stats-listtitle--warn",
			text: t("stats.orphan.title"),
		});
		header.createDiv({
			cls: "opal-stats-listcount",
			text: t("stats.list.count", { count: orphans.length.toLocaleString() }),
		});
		parent.createDiv({ cls: "opal-stats-notice", text: t("stats.orphan.hint") });

		const list = parent.createDiv({ cls: "opal-stats-list" });
		for (const orphan of orphans) {
			const item = list.createDiv({ cls: "opal-stats-item opal-stats-item--orphan" });

			const titleRow = item.createDiv({ cls: "opal-stats-itemtitle" });
			const noteName =
				orphan.entry.notePath.replace(/\.md$/i, "").split("/").pop() || orphan.entry.name;
			const nameEl = titleRow.createSpan({ cls: "opal-stats-notename", text: noteName });
			setTooltip(nameEl, t("stats.openNote"));
			nameEl.addEventListener("click", () => void this.openNote(orphan.entry.notePath));

			titleRow.createSpan({
				cls: "opal-stats-orphan-badge",
				text: t(
					orphan.kind === "detached"
						? "stats.orphan.badge.detached"
						: "stats.orphan.badge.missing"
				),
			});

			const actions = titleRow.createDiv({ cls: "opal-stats-orphan-actions" });

			const linkEl = actions.createDiv({ cls: "opal-stats-itemaction" });
			setIcon(linkEl, "external-link");
			setTooltip(linkEl, t("stats.openLink"));
			linkEl.addEventListener("click", () => window.open(orphan.entry.url, "_blank"));

			if (orphan.kind === "detached") {
				const recoverEl = actions.createDiv({ cls: "opal-stats-itemaction" });
				setIcon(recoverEl, "rotate-ccw");
				setTooltip(recoverEl, t("stats.orphan.recover"));
				recoverEl.addEventListener("click", () => void this.handleRecoverOrphan(orphan.entry, recoverEl));
			}

			const takedownEl = actions.createDiv({
				cls: "opal-stats-itemaction opal-stats-itemaction--danger",
			});
			setIcon(takedownEl, "trash-2");
			setTooltip(takedownEl, t("stats.orphan.takedown"));
			takedownEl.addEventListener("click", () => void this.handleTakeDownOrphan(orphan.entry, takedownEl));

			const metaRow = item.createDiv({ cls: "opal-stats-itemmeta" });
			const chip = metaRow.createDiv({ cls: "opal-stats-linkchip" });
			setIcon(chip.createSpan({ cls: "opal-stats-linkchip-icon" }), "link");
			chip.createSpan({ text: extractPathname(orphan.entry.url) ?? orphan.entry.url });
			setTooltip(chip, orphan.entry.url);
			chip.addEventListener("click", () => window.open(orphan.entry.url, "_blank"));
		}
	}

	/** Render the two header stat cards: published page count + total views. */
	private renderCards(parent: HTMLElement, pageCount: number, totalViews: number | null): void {
		parent.empty();
		const card = (value: string, unit: string, label: string, accent: "blue" | "green") => {
			const el = parent.createDiv({ cls: `opal-stat-card opal-stat-card-${accent}` });
			el.createDiv({ cls: "opal-stat-card-label", text: label });
			const valueRow = el.createDiv({ cls: "opal-stat-card-valuerow" });
			valueRow.createSpan({ cls: "opal-stat-card-value", text: value });
			if (unit) valueRow.createSpan({ cls: "opal-stat-card-unit", text: unit });
			el.createDiv({ cls: "opal-stat-card-accent" });
		};
		card(pageCount.toLocaleString(), "", t("stats.card.pages"), "blue");
		card(
			totalViews == null ? t("stats.views.unknown") : totalViews.toLocaleString(),
			totalViews == null ? "" : t("stats.card.unit.views"),
			t("stats.card.views"),
			"green"
		);
	}

	/** Section heading above a page list: title + total item count. */
	private renderListHeader(parent: HTMLElement, title: string, count: number): void {
		const header = parent.createDiv({ cls: "opal-stats-listheader" });
		header.createDiv({ cls: "opal-stats-listtitle", text: title });
		header.createDiv({
			cls: "opal-stats-listcount",
			text: t("stats.list.count", { count: count.toLocaleString() }),
		});
	}

	/**
	 * The "unpublished" section: same heading shape as {@link renderListHeader},
	 * plus a chevron toggle next to the title that collapses/expands the list
	 * below it (a local UI toggle only — it doesn't touch any note's frontmatter,
	 * unlike the per-row hide button).
	 */
	private renderUnpublishedSection(
		parent: HTMLElement,
		rows: StatsRow[],
		countsAvailable: boolean
	): void {
		const header = parent.createDiv({ cls: "opal-stats-listheader" });
		const titleRow = header.createDiv({ cls: "opal-stats-listheader-titlerow" });
		titleRow.createDiv({ cls: "opal-stats-listtitle", text: t("stats.list.unpublished.title") });
		const toggle = titleRow.createDiv({ cls: "opal-stats-listheader-action" });
		setIcon(toggle, "chevron-down");
		header.createDiv({
			cls: "opal-stats-listcount",
			text: t("stats.list.count", { count: rows.length.toLocaleString() }),
		});

		const panel = parent.createDiv({ cls: "opal-stats-unpublished-panel" });
		this.renderUnpublishedList(panel, rows, countsAvailable);

		const applyState = () => {
			toggle.toggleClass("is-expanded", this.unpublishedExpanded);
			panel.toggleClass("is-collapsed", !this.unpublishedExpanded);
			setTooltip(
				toggle,
				t(this.unpublishedExpanded ? "stats.unpublished.collapse" : "stats.unpublished.expand")
			);
		};
		applyState();
		toggle.addEventListener("click", () => {
			this.unpublishedExpanded = !this.unpublishedExpanded;
			applyState();
		});
	}

	/** Only filter live notes with a successful native snapshot. Other sections
	 * and vault totals stay unchanged, and no extra requests are needed. */
	private renderPublishedFilters(parent: HTMLElement, rows: StatsRow[]): void {
		const modes: ListMode[] = rows.some(row => row.lastVisit !== undefined)
			? ["views", "recent", "zero"] : ["views", "zero"];
		if (!modes.includes(this.listMode)) this.listMode = "views";
		const controls = parent.createDiv({ cls: "opal-stats-controls" });
		const select = controls.createEl("select", { cls: "dropdown", attr: { "aria-label": t("stats.list.mode") } });
		for (const mode of modes) {
			select.createEl("option", { text: t("stats.list." + mode), attr: { value: mode } });
		}
		select.value = this.listMode;
		const results = parent.createDiv();
		const paint = () => {
			results.empty();
			const visible = publishedRows(rows, this.listMode);
			this.renderListHeader(results, t("stats.list.title"), visible.length);
			if (visible.length) this.renderList(results, visible, true);
			else results.createDiv({ cls: "opal-stats-notice", text: t("stats.list.noMatch") });
		};
		select.addEventListener("change", () => {
			this.listMode = modes[select.selectedIndex];
			paint();
		});
		paint();
	}

	/** Stacked cards — one per published page — sized for a narrow sidebar. */
	private renderList(parent: HTMLElement, rows: StatsRow[], countsAvailable: boolean): void {
		const list = parent.createDiv({ cls: "opal-stats-list" });
		for (const row of rows) {
			const item = list.createDiv({ cls: "opal-stats-item" });
			setTooltip(item, t("stats.openDetail"));
			item.addEventListener("click", () =>
				new StatsDetailModal(this.app, this.plugin.settings, row, countsAvailable && !row.untracked).open()
			);

			// Title row: note name opens the note; a hover-revealed action cluster
			// (open page / stop sharing) sits at the end. Every control stops
			// propagation so it doesn't also trigger the item's detail modal.
			const titleRow = item.createDiv({ cls: "opal-stats-itemtitle" });
			const nameEl = titleRow.createSpan({ cls: "opal-stats-notename", text: row.title });
			setTooltip(nameEl, t("stats.openNote"));
			nameEl.addEventListener("click", (e) => {
				e.stopPropagation();
				void this.openNote(row.filePath);
			});

			const actions = titleRow.createDiv({ cls: "opal-stats-titleactions" });

			const linkEl = actions.createDiv({ cls: "opal-stats-itemaction" });
			setIcon(linkEl, "external-link");
			setTooltip(linkEl, t("stats.openLink"));
			linkEl.addEventListener("click", (e) => {
				e.stopPropagation();
				window.open(row.shareLink, "_blank");
			});

			const stopEl = actions.createDiv({
				cls: "opal-stats-itemaction opal-stats-itemaction--danger",
			});
			setIcon(stopEl, "trash-2");
			setTooltip(stopEl, t("menu.unpublish"));
			stopEl.addEventListener("click", (e) => {
				e.stopPropagation();
				void this.handleStopSharing(row.filePath, stopEl);
			});

			// Meta row: short-link pill, view count, and published date.
			const metaRow = item.createDiv({ cls: "opal-stats-itemmeta" });

			const chip = metaRow.createDiv({ cls: "opal-stats-linkchip" });
			const chipIcon = chip.createSpan({ cls: "opal-stats-linkchip-icon" });
			setIcon(chipIcon, "link");
			chip.createSpan({ text: row.path });
			setTooltip(chip, row.shareLink);
			chip.addEventListener("click", (e) => {
				e.stopPropagation();
				window.open(row.shareLink, "_blank");
			});

			const metaGroup = metaRow.createDiv({ cls: "opal-stats-metagroup" });

			const viewsEl = metaGroup.createDiv({ cls: "opal-stats-metaitem" });
			setIcon(viewsEl.createSpan({ cls: "opal-stats-metaicon" }), "eye");
			viewsEl.createSpan({
				text: countsAvailable && !row.untracked
					? t("stats.viewsCount", { count: row.views.toLocaleString() })
					: t("stats.views.unknown"),
			});

			const dateEl = metaGroup.createDiv({ cls: "opal-stats-metaitem" });
			setIcon(dateEl.createSpan({ cls: "opal-stats-metaicon" }), "calendar");
			dateEl.createSpan({ text: formatDate(row.publishedAt) });

			if (countsAvailable && !row.untracked && row.lastVisit !== undefined) {
				const time = visitLabel(row.views, row.lastVisit);
				const last = item.createDiv({ cls: "opal-period-note",
					text: row.lastVisit ? t("stats.lastVisit", { time }) : time });
				if (row.lastVisit) setTooltip(last, row.lastVisit.toLocaleString());
			}
		}
	}

	/**
	 * Stacked cards for taken-down pages — dimmer than {@link renderList}'s live
	 * pages (no click-to-open-detail, no link — the page is offline). Title row
	 * carries name, view count, and published date all inline. Actions (republish
	 * / hide) live in a right-aligned overlay that's invisible until hover: a dark
	 * gradient (darkest at the right edge, fading out to the left) fades in under
	 * the buttons, and fades back out on mouse-leave.
	 */
	private renderUnpublishedList(
		parent: HTMLElement,
		rows: StatsRow[],
		countsAvailable: boolean
	): void {
		const list = parent.createDiv({ cls: "opal-stats-list" });
		const visibleCount = Math.min(this.unpublishedVisibleCount, rows.length);
		for (const row of rows.slice(0, visibleCount)) {
			const item = list.createDiv({ cls: "opal-stats-item opal-stats-item--unpublished" });

			const content = item.createDiv({ cls: "opal-stats-item-content" });
			const titleRow = content.createDiv({ cls: "opal-stats-itemtitle" });
			const nameEl = titleRow.createSpan({ cls: "opal-stats-notename", text: row.title });
			setTooltip(nameEl, t("stats.openNote"));
			nameEl.addEventListener("click", () => void this.openNote(row.filePath));

			// A cached (frozen) view count is always shown; otherwise it falls back
			// to this render's live join, same as the published list.
			const viewsKnown = row.cachedViews !== undefined || (countsAvailable && !row.untracked);
			const viewsEl = titleRow.createDiv({ cls: "opal-stats-metaitem" });
			setIcon(viewsEl.createSpan({ cls: "opal-stats-metaicon" }), "eye");
			viewsEl.createSpan({
				text: viewsKnown
					? t("stats.viewsCount", { count: row.views.toLocaleString() })
					: t("stats.views.unknown"),
			});

			const dateEl = titleRow.createDiv({ cls: "opal-stats-metaitem" });
			setIcon(dateEl.createSpan({ cls: "opal-stats-metaicon" }), "calendar");
			dateEl.createSpan({ text: formatDate(row.publishedAt) });

			// Hover-reveal overlay: gradient mask + the two actions sitting on top of it.
			const hoverlay = item.createDiv({ cls: "opal-stats-item-hoverlay" });
			const actions = hoverlay.createDiv({ cls: "opal-stats-itemactions" });
			const republishBtn = actions.createDiv({ cls: "opal-stats-itemaction" });
			setIcon(republishBtn, "rotate-ccw");
			setTooltip(republishBtn, t("stats.unpublished.republish"));
			republishBtn.addEventListener("click", () => void this.handleRepublish(row.filePath, republishBtn));

			const hideBtn = actions.createDiv({
				cls: "opal-stats-itemaction opal-stats-itemaction--danger",
			});
			setIcon(hideBtn, "eye-off");
			setTooltip(hideBtn, t("stats.unpublished.hide"));
			hideBtn.addEventListener("click", () => void this.handleHide(row.filePath));
		}

		// Only the first page of rows is ever painted at once — with take-down
		// history routinely running into the dozens, rendering everyone's icons
		// and hover overlays up front is real, avoidable layout/paint cost.
		if (rows.length > visibleCount) {
			const loadMoreBtn = parent.createDiv({ cls: "opal-stats-loadmore" });
			loadMoreBtn.setText(
				t("stats.unpublished.loadMore", { count: (rows.length - visibleCount).toLocaleString() })
			);
			loadMoreBtn.addEventListener("click", () => {
				this.unpublishedVisibleCount += UNPUBLISHED_PAGE_SIZE;
				void this.refreshList();
			});
		}
	}

	/**
	 * Stop sharing a live page straight from the "currently sharing" list, then
	 * sync silently (see {@link handleRepublish}). On the next repaint the row
	 * drops out of this list and into the "unpublished" section.
	 */
	private async handleStopSharing(filePath: string, trigger: HTMLElement): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!(file instanceof TFile)) return;
		trigger.addClass("is-loading");
		try {
			await this.plugin.unpublishFromStatsUi(file);
		} finally {
			trigger.removeClass("is-loading");
		}
		await this.refreshList();
	}

	/**
	 * Republish a taken-down note in place, then sync silently — the button's
	 * own spinner already communicates progress, so this deliberately uses the
	 * cheap {@link refreshList} (no skeleton, no network) rather than a full
	 * {@link render}, which would otherwise flash the whole list to a
	 * placeholder just to reflect one row's status change.
	 */
	private async handleRepublish(filePath: string, trigger: HTMLElement): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!(file instanceof TFile)) return;
		trigger.addClass("is-loading");
		try {
			await this.plugin.republishFromUi(file);
		} finally {
			trigger.removeClass("is-loading");
		}
		await this.refreshList();
	}

	/** Drop a taken-down note's record from the unpublished list, then sync silently (see {@link handleRepublish}). */
	private async handleHide(filePath: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!(file instanceof TFile)) return;
		await this.plugin.hideShareRecordFromUi(file);
		await this.refreshList();
	}

	/** Re-adopt a detached ledger entry (see {@link handleRepublish}). */
	private async handleRecoverOrphan(entry: LedgerEntry, trigger: HTMLElement): Promise<void> {
		trigger.addClass("is-loading");
		try {
			await this.plugin.recoverOrphan(entry);
		} finally {
			trigger.removeClass("is-loading");
		}
		await this.refreshList();
	}

	/** Delete an orphaned ledger entry's OSS page (see {@link handleRepublish}). */
	private async handleTakeDownOrphan(entry: LedgerEntry, trigger: HTMLElement): Promise<void> {
		trigger.addClass("is-loading");
		try {
			await this.plugin.takeDownOrphan(entry);
		} finally {
			trigger.removeClass("is-loading");
		}
		await this.refreshList();
	}

	/**
	 * Persist each not-yet-cached unpublished row's just-fetched view count into
	 * frontmatter (`share_views_cached`), so later renders never re-fetch it — a
	 * taken-down page's traffic is frozen, there's nothing left to refresh.
	 */
	private async cacheUnpublishedViews(rows: StatsRow[]): Promise<void> {
		for (const row of rows) {
			if (row.cachedViews !== undefined) continue;
			const file = this.app.vault.getAbstractFileByPath(row.filePath);
			if (!(file instanceof TFile)) continue;
			await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
				fm[SHARE_VIEWS_CACHE_KEY] = row.views;
			});
		}
	}

	private async openNote(filePath: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (file instanceof TFile) {
			await this.app.workspace.getLeaf(false).openFile(file);
		}
	}
}
