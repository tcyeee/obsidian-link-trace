import { MarkdownView, Notice, Plugin, TFile, debounce, setIcon, setTooltip } from "obsidian";
import { exportToZip, prepareExport, generateUniqueName, collectSubNoteTree, flattenSubTree, rewriteInternalLinks, makeUniquePrefixStripper, type ExportResult } from "./src/publish/exporter";
import { uploadPage, deletePage, listPublishedNames, ensureKatexAssets, katexBaseUrl, getStore, type UploadedPage } from "./src/publish/storage";
import { confirmLegacyDeletion } from "./src/ui/confirm-legacy-deletion";
import { ShareOnlineSettings, DEFAULT_SETTINGS, ShareOnlineSettingTab } from "./src/ui/settings";
import { t, setLanguage } from "./src/core/i18n";
import { LogReader } from "./src/analytics/log-sync";
import type { LogConfig } from "./src/analytics/log-config";
import { registerPage } from "./src/analytics/link-trace";
import { noteHash, readNoteStyles } from "./src/render/note-styles";
import { isPublishedFrontmatter, extractNoteName, sharePath } from "./src/core/share-status";
import {
	type LedgerData,
	type LedgerEntry,
	type Orphan,
	normalizeLedger,
	recordPublish,
	markUnpublished,
	renameNotePath,
	findByName,
	findLiveByNotePath,
	findOrphans,
} from "./src/publish/ledger";
import { SharePopover } from "./src/ui/share-popover";
import { ShareStatsView, VIEW_TYPE_SHARE_STATS } from "./src/analytics/stats-view";

export default class ShareOnlinePlugin extends Plugin {
	settings: ShareOnlineSettings;
	sharePopover: SharePopover;
	logs: LogReader;
	/** Durable record of every page uploaded to OSS — see src/publish/ledger.ts. */
	ledger: LedgerData = normalizeLedger(null);
	private statusBarEl: HTMLElement;

	async onload() {
		await this.loadSettings();
		this.logs = new LogReader(this.app, () => this.settings);
		this.addSettingTab(new ShareOnlineSettingTab(this.app, this));
		this.sharePopover = new SharePopover(this);

		this.addCommand({
			id: "export-current-note-to-desktop",
			name: t("cmd.exportLocal"),
			callback: () => this.exportCurrentNote(),
		});

		this.addCommand({
			id: "export-current-note-to-oss",
			name: t("cmd.exportOss"),
			// Reuse the in-popover publish path: open the confirm panel (anchored to the
			// status-bar icon) so the user gets the sub-page hierarchy, checkboxes and cap.
			callback: () => this.sharePopover.openPublishConfirm(this.statusBarEl),
		});

		// ── Share-stats page (dedicated tab + ribbon + command) ──────────────
		this.registerView(VIEW_TYPE_SHARE_STATS, (leaf) => new ShareStatsView(leaf, this));
		this.addRibbonIcon("bar-chart-3", t("stats.ribbon"), () => void this.activateStatsView());
		this.addCommand({
			id: "open-share-stats",
			name: t("stats.command"),
			callback: () => void this.activateStatsView(),
		});

		// ── Status bar share button ──────────────────────────────────────
		this.statusBarEl = this.addStatusBarItem();
		this.statusBarEl.addClass("opal-status-bar-btn");
		setTooltip(this.statusBarEl, t("statusbar.shareNote"));
		setIcon(this.statusBarEl, "share-2");
		void this.updateStatusBar();

		this.statusBarEl.addEventListener("click", () => void this.sharePopover.toggle(this.statusBarEl));

		this.registerEvent(
			this.app.workspace.on("active-leaf-change", (leaf) => {
				this.sharePopover.close();
				void this.updateStatusBar();
				// Belt-and-suspenders: the view's own metadataCache listener (see
				// ShareStatsView.onOpen) already keeps the page list live in the
				// background even while this tab isn't on top, so this cheap
				// (no-network) re-scan is just a safety net for switching to it.
				if (leaf?.view instanceof ShareStatsView) void leaf.view.refreshList();
			})
		);

		this.registerEvent(
			this.app.metadataCache.on("changed", (changedFile) => {
				const active = this.app.workspace.getActiveFile();
				if (active && changedFile.path === active.path) {
					void this.updateStatusBar();
				}
			})
		);

		this.registerEvent(
			this.app.workspace.on("layout-change", () => this.sharePopover.close())
		);

		// Keep the ledger's notePath back-references valid across note renames/moves,
		// so a published note doesn't look orphaned just because it was moved.
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (file instanceof TFile && renameNotePath(this.ledger, oldPath, file.path)) {
					void this.persist();
					this.refreshStatsView();
				}
			})
		);

		// Keep the online copy until the user explicitly takes it down. Coalesce
		// folder deletions and ignore notes already restored by a sync operation.
		const deletedPaths = new Set<string>();
		const refreshAfterDelete = debounce(() => {
			const missing = this.ledger.entries.filter(e => e.live && deletedPaths.has(e.notePath)
				&& !this.app.vault.getFileByPath(e.notePath));
			deletedPaths.clear();
			this.refreshStatsView();
			if (!missing.length) return;
			const notice = new Notice(t("orphan.deleted", { count: String(missing.length) }), 10000);
			const button = notice.messageEl.createEl("button", { text: t("stats.command") });
			button.addEventListener("click", () => {
				notice.hide();
				void this.activateStatsView();
			});
		}, 300, true);
		this.register(() => refreshAfterDelete.cancel());
		this.registerEvent(this.app.vault.on("delete", file => {
			if (!(file instanceof TFile) || !this.isMarkdown(file)) return;
			deletedPaths.add(file.path);
			refreshAfterDelete();
		}));

		// Reflect stale state on the status-bar icon while the note is edited.
		const debouncedStatusRefresh = debounce(() => void this.updateStatusBar(), 500, true);
		this.registerEvent(
			this.app.workspace.on("editor-change", () => debouncedStatusRefresh())
		);
		this.registerEvent(this.app.workspace.on("css-change", () => debouncedStatusRefresh()));
	}

	async loadSettings() {
		const raw = (await this.loadData()) as Record<string, unknown> | null;
		// data.json used to be the bare settings object; it's now
		// `{ settings, ledger }`. Legacy blobs always carry `storageProvider`.
		const wrapped = !!raw && typeof raw === "object" && "settings" in raw && !("storageProvider" in raw);
		const rawSettings = (wrapped ? raw["settings"] : raw) as
			| (Partial<Omit<ShareOnlineSettings, "analyticsProvider">> & {
				includeLinkedNotes?: boolean;
				analyticsProvider?: string;
				analyticsOrigin?: string;
				analyticsEnabled?: boolean;
				visitDetails?: boolean;
				goatcounterEndpoint?: string;
				goatcounterApiToken?: string;
			})
			| null
			| undefined;
		const {
			analyticsOrigin: _oldOrigin, includeLinkedNotes, analyticsProvider, analyticsEnabled,
			goatcounterEndpoint, goatcounterApiToken: _oldToken, visitDetails, ...saved
		} = rawSettings ?? {};
		this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
		// Before provider selection, a nonempty endpoint enabled statistics. Never
		// redirect a custom installation's traffic to a different operator.
		const endpoint = typeof goatcounterEndpoint === "string" ? goatcounterEndpoint.trim() : "";
		const legacy = analyticsProvider === "goatcounter" || (!analyticsProvider && !!endpoint);
		const wasEnabled = legacy && analyticsEnabled !== false;
		const useBuiltIn = !endpoint || endpoint === "https://stats.viii.me/count";
		if (analyticsProvider === "link-trace" || (wasEnabled && useBuiltIn)) {
			this.settings.analyticsProvider = "link-trace";
		}
		// Migrate the legacy boolean toggle to the export-level dropdown.
		if (rawSettings && rawSettings.exportLevel === undefined && typeof includeLinkedNotes === "boolean") {
			this.settings.exportLevel = includeLinkedNotes ? 2 : 1;
		}
		setLanguage(this.settings.language);
		this.ledger = normalizeLedger(wrapped ? raw["ledger"] : null);
		if (legacy || goatcounterEndpoint !== undefined || _oldToken !== undefined || visitDetails !== undefined) {
			if (wasEnabled) new Notice(t(useBuiltIn ? "stats.migrated" : "stats.customDisabled"), 10000);
			else if (visitDetails === false && this.settings.analyticsProvider === "link-trace") {
				new Notice(t("stats.detailsMigrated"), 10000);
			}
			try {
				await this.persist();
			} catch {
				// A temporarily read-only vault must still start without legacy requests.
				new Notice(t("stats.migrationSaveFailed"));
			}
		}
	}

	async setAnalyticsEnabled(enabled: boolean) {
		const previous = this.settings.analyticsProvider;
		this.settings.analyticsProvider = enabled ? "link-trace" : "off";
		try {
			await this.saveSettings();
		} catch (error) {
			this.settings.analyticsProvider = previous;
			throw error;
		}
		// Pausing analytics preserves the user's log connection and cloud delivery rule.
		this.logs.reset();
		this.refreshAnalyticsViews();
	}

	async setAgentLogs(config: LogConfig | undefined) {
		const previous = this.settings.agentLogs;
		this.settings.agentLogs = config;
		try {
			await this.saveSettings();
		} catch (error) {
			this.settings.agentLogs = previous;
			throw error;
		}
		this.logs.reset(true);
		this.refreshAnalyticsViews();
	}

	private refreshAnalyticsViews() {
		this.sharePopover.close();
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_SHARE_STATS)) {
			if (leaf.view instanceof ShareStatsView) void leaf.view.refresh();
		}
	}

	async saveSettings() {
		await this.persist();
	}

	/** Persist settings + ledger together — they share data.json. */
	async persist() {
		await this.saveData({ settings: this.settings, ledger: this.ledger });
	}

	/** Reveal the share-stats view, reusing an open one or opening it in the right sidebar. */
	async activateStatsView(): Promise<void> {
		const { workspace } = this.app;
		const existing = workspace.getLeavesOfType(VIEW_TYPE_SHARE_STATS);
		if (existing.length > 0) {
			await workspace.revealLeaf(existing[0]);
			// An already-open leaf doesn't auto-refresh, so re-scan now — otherwise
			// reopening the tab right after a publish/unpublish shows stale state.
			if (existing[0].view instanceof ShareStatsView) void existing[0].view.refresh();
			return;
		}
		const leaf = workspace.getRightLeaf(false);
		if (!leaf) return;
		await leaf.setViewState({ type: VIEW_TYPE_SHARE_STATS, active: true });
		await workspace.revealLeaf(leaf);
	}

	/**
	 * Silently sync any open share-stats view's page list after a publish state
	 * change (publish, unpublish, hide, republish) — a cheap frontmatter re-scan
	 * with no network call and no loading skeleton, so the action feels instant
	 * rather than flashing the whole list to a placeholder and back. View counts
	 * lag behind until the user manually refreshes or reopens the tab, which is
	 * fine since they aren't time-sensitive the way list membership is.
	 */
	private refreshStatsView(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_SHARE_STATS)) {
			if (leaf.view instanceof ShareStatsView) void leaf.view.refreshList();
		}
	}

	// ── Frontmatter helpers ───────────────────────────────────────────────

	/** Last-known share link, or "" if this note has never been published. Kept
	 *  around after unpublish so a republish can reuse the same address — use
	 *  {@link isPublished} to know whether the link is actually live. */
	getShareLink(file: TFile): string {
		return (this.app.metadataCache.getFileCache(file)?.frontmatter?.["share_link"] as string | undefined) ?? "";
	}

	/** True when the note is currently live at its share link (not just previously published). */
	isPublished(file: TFile): boolean {
		return isPublishedFrontmatter(this.app.metadataCache.getFileCache(file)?.frontmatter);
	}

	private async setShareMeta(file: TFile, { url, storageBase }: UploadedPage, hash: string, sub = false): Promise<void> {
		const time = new Date().toISOString();
		// The upload succeeded even if the note was deleted or replaced in flight.
		// Persist the online page before attempting the fallible local write.
		recordPublish(this.ledger, {
			name: extractNoteName(url),
			url,
			storageBase,
			notePath: file.path,
			publishedAt: time,
			bodyHash: hash,
			live: true,
			sub,
		});
		await this.persist();
		try {
			this.requireCurrentFile(file);
			await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
				fm["share_link"] = url;
				fm["share_time"] = time;
				fm["share_hash"] = hash;
				fm["share_status"] = "published";
			});
		} catch {
			this.refreshStatsView();
			throw new Error(t("orphan.writeFailed", { url }));
		}
	}

	private requireCurrentFile(file: TFile): void {
		if (this.app.vault.getFileByPath(file.path) !== file) throw new Error(t("stats.pageChanged"));
	}

	/** Close the exact share that was deleted, even if its file disappeared during the request. */
	private async takeDownPage(url: string, file: TFile | null): Promise<boolean> {
		const name = extractNoteName(url);
		const entry = findByName(this.ledger, name);
		const publishedUrl = entry?.live ? entry.url : url;
		// The user may also have replaced the domain directly in share_link.
		if (publishedUrl !== url) {
			const path = sharePath(url);
			if (entry?.notePath !== file?.path || !path || path !== sharePath(publishedUrl)) {
				throw new Error(t("stats.pageChanged"));
			}
		}
		const deleted = await deletePage(this.settings, name, publishedUrl, entry?.storageBase,
			target => confirmLegacyDeletion(this.app, publishedUrl, target));
		if (!deleted) return false;
		if (markUnpublished(this.ledger, name)) await this.persist();
		if (file && this.app.vault.getFileByPath(file.path) === file && this.getShareLink(file) === url) {
			await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
				if (fm["share_link"] === url) fm["share_status"] = "unpublished";
			});
		}
		return true;
	}

	/**
	 * Hide a taken-down note's record from the stats page's "unpublished" list
	 * (it stays reachable only via the note itself). `share_link` is left
	 * untouched so a later republish can still reuse the same address.
	 */
	async hideShareRecordFromUi(file: TFile): Promise<void> {
		await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
			fm["share_status"] = "hidden";
		});
		this.refreshStatsView();
	}

	// ── File type helper ──────────────────────────────────────────────────

	/** Only Markdown notes can be published / shared. */
	private isMarkdown(file: TFile | null): file is TFile {
		return !!file && file.extension === "md";
	}

	// ── Status bar ───────────────────────────────────────────────────────

	private async updateStatusBar(): Promise<void> {
		const file = this.app.workspace.getActiveFile();
		// Only Markdown notes can be shared — hide the icon for anything else
		if (!this.isMarkdown(file)) {
			this.statusBarEl.hide();
			return;
		}
		this.statusBarEl.show();
		const published = this.isPublished(file);
		const stale = published ? await this.isStale(file) : false;
		// The ledger still says this note has a live page, but its frontmatter no
		// longer does — a "ghost page" (usually a Cmd+Z right after publishing).
		const detached = !published && !!findLiveByNotePath(this.ledger, file.path);
		// Active file may have changed during the async read — re-check before painting.
		if (this.app.workspace.getActiveFile()?.path !== file.path) return;
		this.statusBarEl.toggleClass("opal-status-published", published && !stale);
		this.statusBarEl.toggleClass("opal-status-stale", published && stale);
		this.statusBarEl.toggleClass("opal-status-detached", detached);
		setTooltip(
			this.statusBarEl,
			detached
				? t("statusbar.detached")
				: !published
					? t("statusbar.shareNote")
					: stale
						? t("statusbar.stale")
						: t("statusbar.published")
		);
	}

	// ── Orphan ("ghost page") recovery ────────────────────────────────────

	/** Live ledger pages the vault no longer accounts for — see {@link findOrphans}. */
	detectOrphans(): Orphan[] {
		return findOrphans(
			this.ledger,
			(path) => {
				const f = this.app.vault.getAbstractFileByPath(path);
				return f instanceof TFile ? this.app.metadataCache.getFileCache(f)?.frontmatter : null;
			},
			(path) => this.app.vault.getAbstractFileByPath(path) instanceof TFile
		);
	}

	/** Write the publish frontmatter a detached note lost back from the ledger record. */
	async recoverOrphan(entry: LedgerEntry): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(entry.notePath);
		if (!(file instanceof TFile)) {
			new Notice(t("orphan.recover.missing"));
			return;
		}
		let restored = false;
		await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
			if (fm["share_link"] && fm["share_link"] !== entry.url) return;
			fm["share_link"] = entry.url;
			fm["share_time"] = entry.publishedAt;
			fm["share_hash"] = entry.bodyHash;
			fm["share_status"] = "published";
			restored = true;
		});
		void this.updateStatusBar();
		this.refreshStatsView();
		new Notice(t(restored ? "orphan.recover.done" : "stats.pageChanged"));
	}

	/** Take a ghost page down on OSS and close out its ledger record. */
	async takeDownOrphan(entry: LedgerEntry): Promise<void> {
		const file = this.app.vault.getFileByPath(entry.notePath);
		if (!entry.live || (file && this.isPublished(file) && this.getShareLink(file) === entry.url)) {
			new Notice(t("stats.pageChanged"));
			this.refreshStatsView();
			return;
		}
		if (!await this.takeDownPage(entry.url, file)) return;
		void this.updateStatusBar();
		this.refreshStatsView();
		new Notice(t("orphan.takedown.done"));
	}

	/** True when a publish route is selected and its credentials are all present. */
	isPublishReady(): boolean {
		if (this.settings.storageProvider === "none") return false;
		return getStore(this.settings).isConfigured;
	}

	/** True when the note's current body or note-specific CSS differs from the published snapshot. */
	async isStale(file: TFile, publishedHash?: string): Promise<boolean> {
		const shareHash: unknown = publishedHash ?? this.app.metadataCache.getFileCache(file)?.frontmatter?.["share_hash"];
		if (typeof shareHash !== "string" && typeof shareHash !== "number") return true;
		// Only source mode has a live editor. In reading mode its buffer can be empty or outdated.
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const raw =
			view?.file?.path === file.path && view.getMode() === "source" && view.editor
				? view.editor.getValue()
				: await this.app.vault.cachedRead(file);
		return noteHash(raw, readNoteStyles(raw)) !== String(shareHash);
	}

	// ── Popover-driven actions ─────────────────────────────────────────────

	openShareLink(file: TFile): void {
		const url = this.getShareLink(file);
		if (url) activeWindow.open(url, "_blank");
	}

	/**
	 * Publish the note plus the given linked sub-notes. Sub-note selection now
	 * happens inline in the share popover (no separate modal), so this just runs
	 * the publish — progress/result are shown back in the popover by `doPublish`.
	 * Only reachable while the note is unpublished, but it may carry a `share_link`
	 * from before it was taken down — reuse that name so the address doesn't change.
	 */
	publishFromUi(file: TFile, subNotes: { file: TFile; shareLink: string }[]): void {
		if (this.settings.storageProvider === "none") {
			new Notice(t("notice.noRoute"));
			return;
		}
		if (!this.isPublishReady()) {
			new Notice(t("notice.routeNotConfigured"));
			return;
		}
		const existingUrl = this.getShareLink(file);
		const existingName = existingUrl ? extractNoteName(existingUrl) : undefined;
		void this.doPublish(file, subNotes, existingName);
	}

	/** Unpublish the note plus the sub-notes the user ticked in the popover's confirm panel. */
	unpublishFromUi(file: TFile, subNotesToDelete: { file: TFile; shareLink: string }[]): void {
		void this.doUnpublish(file, subNotesToDelete);
	}

	async exportFromUi(file: TFile): Promise<void> {
		await this.exportFile(file);
	}

	// ── Actions ──────────────────────────────────────────────────────────

	private async doPublish(
		file: TFile,
		subNotes: { file: TFile; shareLink: string }[],
		existingName?: string,
		successText = t("toast.publishSuccess"),
		copyToClipboard = true,
		updateExisting = false,
		/**
		 * When true, drive feedback through toast Notices instead of the status-bar
		 * share popover. The popover is anchored to the status bar and renders the
		 * *active editor note's* publish state — misleading when the action was
		 * triggered from the stats view against some other note (which supplies its
		 * own per-row progress spinner anyway).
		 */
		silent = false
	): Promise<boolean> {
		// Progress + success are shown inside the share popover (anchored to the
		// status-bar icon) rather than as a separate toast. The popover's bar starts
		// climbing on a fake ramp the moment publishing begins; the real step count
		// reported here (one step per uploaded page: each uploaded sub-note plus the
		// main page) only raises a floor that can push the bar ahead of the ramp.
		// On a fresh publish, already-published sub-notes are reused and do no upload
		// work; on an update (`updateExisting`), they are re-rendered and re-uploaded
		// in place so linked pages reflect the latest content too. A sub-note whose
		// share_link survived an earlier unpublish (share_status: "unpublished")
		// counts as needing upload too, since its OSS object was deleted.
		const total =
			(updateExisting ? subNotes.length : subNotes.filter((sn) => !this.isPublished(sn.file)).length) + 1;
		let done = 0;
		const progress = (label: string) => {
			if (!silent) this.sharePopover.showProgress(this.statusBarEl, label, done, total);
		};
		progress(t("toast.progress.rendering"));
		try {
			// Seed with every name already published to OSS so new names never
			// overwrite an unrelated note; reused names go in too so freshly
			// generated sub-note names avoid them.
			const usedNames = await listPublishedNames(this.settings);
			const mainName = existingName ?? generateUniqueName(usedNames, this.settings.pageLinkLength);
			usedNames.add(mainName);
			const katexBase = katexBaseUrl(this.settings);
			// Do not block publication or silently fall back to a different provider
			// if registration fails. Avoid retrying once per sub-page during an outage.
			let unavailable = false;
			let warnedDetails = false;
			const analyticsFor = async (name: string) => {
				if (this.settings.analyticsProvider !== "link-trace" || unavailable) return undefined;
				try {
					const store = getStore(this.settings);
					const link = store.publicUrl(`${store.prefix}/${name}`);
					const config = await registerPage(this.app.secretStorage, link);
					if (!config.details && !warnedDetails) {
						warnedDetails = true;
						new Notice(t("stats.detailsUnavailable"));
					}
					return config;
				} catch {
					unavailable = true;
					new Notice(t("stats.registrationFailed"));
					return undefined;
				}
			};
			// Self-hosted KaTeX is provisioned once, the first time a math page is published.
			let katexProvisioned = false;
			const ensureKatex = async () => {
				if (katexProvisioned) return;
				await ensureKatexAssets(this.settings);
				katexProvisioned = true;
			};
			const pageTitle = await makeUniquePrefixStripper(this.app, this.settings.stripUniquePrefix);
			const result = await prepareExport(this.app, this.app.vault, file, mainName, katexBase, await analyticsFor(mainName), pageTitle(file.basename));
			// Seed the map with the main note so sub-pages can link back to it.
			const subFolderMap = new Map<string, string>();
			subFolderMap.set(file.basename, mainName);
			subFolderMap.set(file.path.replace(/\.md$/i, ""), mainName);

			// Pass 1 — assign names and render every page we'll upload, building the
			// full link map first so each page (sub-pages included) can be rewritten
			// to point at any sibling/parent/child page in pass 2.
			type Pending = { file: TFile; result: ExportResult } | null;
			const pending: Pending[] = [];
			for (const sn of subNotes) {
				const reuseName = sn.shareLink ? extractNoteName(sn.shareLink) : undefined;
				if (reuseName && !updateExisting && this.isPublished(sn.file)) {
					// Fresh publish, sub-note still live: reuse the already-published
					// page as-is, only register its name so links resolve to it.
					usedNames.add(reuseName);
					subFolderMap.set(sn.file.basename, reuseName);
					subFolderMap.set(sn.file.path.replace(/\.md$/i, ""), reuseName);
					pending.push(null);
				} else {
					// A newly-linked sub-note (new name), an already-published one being
					// re-rendered on an update, or a previously-unpublished one — all
					// re-uploaded, reusing its old name (if any) so old links keep working.
					const noteName =
						reuseName ?? generateUniqueName(usedNames, this.settings.pageLinkLength);
					if (reuseName) usedNames.add(reuseName);
					const subResult = await prepareExport(this.app, this.app.vault, sn.file, noteName, katexBase, await analyticsFor(noteName), pageTitle(sn.file.basename));
					subFolderMap.set(sn.file.basename, subResult.noteName);
					subFolderMap.set(sn.file.path.replace(/\.md$/i, ""), subResult.noteName);
					pending.push({ file: sn.file, result: subResult });
				}
			}

			// Pass 2 — rewrite internal links against the complete map, then upload.
			for (const p of pending) {
				if (!p) continue;
				if (p.result.hasMath) await ensureKatex();
				progress(t("toast.progress.subPage", { done: String(done + 1), total: String(total) }));
				const subHtml = rewriteInternalLinks(p.result.html, subFolderMap, false, pageTitle);
				this.requireCurrentFile(p.file);
				const subPage = await uploadPage(
					this.settings,
					this.app.vault,
					p.result.noteName,
					subHtml,
					p.result.images
				);
				await this.setShareMeta(p.file, subPage, p.result.bodyHash, true);
				done++;
				progress(t("toast.progress.subPage", { done: String(done), total: String(total) }));
			}

			const mainHtml = rewriteInternalLinks(result.html, subFolderMap, false, pageTitle);
			if (result.hasMath) await ensureKatex();
			progress(t("toast.progress.mainPage"));
			this.requireCurrentFile(file);
			const page = await uploadPage(
				this.settings,
				this.app.vault,
				result.noteName,
				mainHtml,
				result.images
			);
			await this.setShareMeta(file, page, result.bodyHash);
			const { url } = page;
			void this.updateStatusBar();
			this.refreshStatsView();
			if (copyToClipboard) {
				await navigator.clipboard.writeText(url);
			}
			if (silent) new Notice(successText);
			else await this.sharePopover.showResult(this.statusBarEl, file, successText, { url, bodyHash: result.bodyHash });
			return true;
		} catch (err: unknown) {
			const msg = t("toast.publishFailed", { error: (err as Error).message });
			if (silent) new Notice(msg);
			else this.sharePopover.showError(this.statusBarEl, msg);
			console.error(err);
			return false;
		}
	}

	private async doUnpublish(
		file: TFile,
		subNotesToDelete: { file: TFile; shareLink: string }[],
		/** See {@link doPublish}'s `silent` — toast Notices instead of the status-bar popover. */
		silent = false
	): Promise<void> {
		// The bar starts on a fake ramp the moment unpublishing begins; the real step
		// count here (one step per deleted page: each selected sub-note plus the main
		// page — a failed sub-note delete is non-fatal but still advances the step,
		// it's over either way) only raises a floor, matching the publish flow.
		const mainUrl = this.isPublished(file) ? this.getShareLink(file) : "";
		const total = subNotesToDelete.length + (mainUrl ? 1 : 0);
		let done = 0;
		const progress = (label: string) => {
			if (!silent) this.sharePopover.showProgress(this.statusBarEl, label, done, total);
		};
		progress(t("toast.stopping"));
		try {
			// Delete selected sub-notes first (errors are non-fatal — collected and
			// surfaced in the result banner rather than as a separate notice)
			const failedSubs: string[] = [];
			for (const sn of subNotesToDelete) {
				progress(t("toast.progress.deleteSub", { done: String(done + 1), total: String(total) }));
				try {
					if (!await this.takeDownPage(sn.shareLink, sn.file)) failedSubs.push(sn.file.basename);
				} catch (err: unknown) {
					console.error(`删除二级笔记失败 (${sn.file.basename}):`, err);
					failedSubs.push(sn.file.basename);
				}
				done++;
				progress(t("toast.progress.deleteSub", { done: String(done), total: String(total) }));
			}

			// Delete main note (fatal on failure)
			if (mainUrl) {
				progress(t("toast.progress.deleteMain"));
				if (!await this.takeDownPage(mainUrl, file)) {
					if (!silent) this.sharePopover.close();
					this.refreshStatsView();
					return;
				}
			}
			void this.updateStatusBar();
			this.refreshStatsView();
			const successText =
				failedSubs.length > 0
					? t("toast.stoppedWithWarn", { names: failedSubs.join("、") })
					: t("toast.stopped");
			if (silent) new Notice(successText);
			else await this.sharePopover.showResult(this.statusBarEl, file, successText, null);
		} catch (err: unknown) {
			const msg = t("toast.stopFailed", { error: (err as Error).message });
			if (silent) new Notice(msg);
			else this.sharePopover.showError(this.statusBarEl, msg);
			console.error(err);
		}
	}

	/** Flatten the export hierarchy (per the configured level) into a publish list. */
	private async collectSubNotes(file: TFile): Promise<{ file: TFile; shareLink: string }[]> {
		if (this.settings.exportLevel <= 1) return [];
		const { nodes } = await collectSubNoteTree(this.app, file, this.settings.exportLevel - 1);
		return flattenSubTree(nodes).map((n) => ({ file: n.file, shareLink: n.shareLink }));
	}

	private async updateNote(file: TFile, successText = t("toast.updateSuccess"), silent = false) {
		const existingUrl = this.getShareLink(file);
		const existingName = existingUrl ? extractNoteName(existingUrl) : undefined;
		// Update re-uploads already-published sub-notes too (updateExisting=true), so
		// their content stays current — but it must NEVER publish a linked note for the
		// first time as a silent side effect of updating the main note (that would push
		// private, unreviewed content live without explicit confirmation). Sub-notes
		// dropped from the note simply aren't in `subNotes`, so they're left as-is.
		const subNotes = (await this.collectSubNotes(file)).filter((sn) => this.isPublished(sn.file));
		return this.doPublish(file, subNotes, existingName, successText, false, true, silent);
	}

	async updateFromUi(file: TFile): Promise<void> {
		await this.updateNote(file);
	}

	/** Update a live page or restore a taken-down page from the stats view. */
	async republishFromUi(file: TFile): Promise<boolean> {
		const success = t(this.isPublished(file) ? "toast.updateSuccess" : "toast.republishSuccess");
		return this.updateNote(file, success, true);
	}

	/**
	 * Stop sharing a note straight from the stats page's "currently sharing"
	 * list: takes down the main page plus every currently-published sub-note
	 * (the interactive sub-note picker only lives in the status-bar popover).
	 * Runs `silent` so feedback is a toast Notice, not the status-bar popover —
	 * that popover reflects the *active editor note*, not this one, and the stats
	 * row shows its own progress spinner (see {@link doPublish}'s `silent`).
	 */
	async unpublishFromStatsUi(file: TFile): Promise<void> {
		const subNotes = (await this.collectSubNotes(file)).filter((sn) => this.isPublished(sn.file));
		await this.doUnpublish(file, subNotes, true);
	}

	private async exportCurrentNote() {
		const file = this.app.workspace.getActiveFile();
		if (!this.isMarkdown(file)) {
			new Notice(t("notice.onlyMarkdown.publish"));
			return;
		}
		await this.exportFile(file);
	}

	/**
	 * Hand the user a ZIP of the rendered page(s) via a browser download, so they
	 * decide where it lands — no Node `fs` / native dialog, just a Blob anchor.
	 */
	private triggerDownload(zip: Uint8Array, fileName: string): void {
		const blob = new Blob([zip], { type: "application/zip" });
		const url = URL.createObjectURL(blob);
		const a = createEl("a", { href: url, attr: { download: fileName } });
		a.click();
		// Defer revoke so the download has grabbed the URL first.
		window.setTimeout(() => URL.revokeObjectURL(url), 1000);
	}

	private async exportFile(file: TFile): Promise<void> {
		this.sharePopover.showBusy(this.statusBarEl, t("toast.exporting"));
		// Let the browser paint the loading spinner before the heavy, mostly-
		// synchronous render work in exportToZip hogs the main thread.
		await new Promise<void>((resolve) =>
			window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))
		);
		try {
			const { zip } = await exportToZip(
				this.app,
				this.app.vault,
				file,
				this.settings.exportLevel,
				this.settings.pageLinkLength,
				this.settings.stripUniquePrefix
			);
			this.triggerDownload(zip, `${file.basename}.zip`);
			// A local export changes no publish state — re-derive the card's current state.
			await this.sharePopover.showResult(this.statusBarEl, file, t("toast.exportSuccess"));
		} catch (err: unknown) {
			this.sharePopover.showError(this.statusBarEl, t("toast.exportFailed", { error: (err as Error).message }));
			console.error(err);
		}
	}

	onunload() {
		this.logs?.reset();
		this.sharePopover?.close();
	}
}
