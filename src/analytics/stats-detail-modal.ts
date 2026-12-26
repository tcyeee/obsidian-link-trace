import { mountLogStats } from "../ui/log-stats";
import type { LogReport } from "./log-sync";
import { renderPeriod, renderRepublishPrompt, renderVisits } from "./native-stats";
import { readDetail, readOlderVisits } from "./link-trace";
import { Modal, setIcon } from "obsidian";
import type { App } from "obsidian";
import { t } from "../core/i18n";
import type { ShareOnlineSettings } from "../ui/settings";
import { canReadAnalytics, type StatsRow } from "./analytics";

/** Format a timestamp as local date + 24h time, e.g. "2026-06-15 14:30"; null → em dash. */
function formatDateTime(ms: number | null): string {
	if (ms == null) return t("stats.views.unknown");
	const d = new Date(ms);
	if (isNaN(d.getTime())) return t("stats.views.unknown");
	const pad = (n: number) => String(n).padStart(2, "0");
	return (
		`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
		`${pad(d.getHours())}:${pad(d.getMinutes())}`
	);
}

/** Per-page analytics opened from the statistics view. */
export class StatsDetailModal extends Modal {
	constructor(
		app: App,
		private settings: ShareOnlineSettings,
		private row: StatsRow,
		private countsAvailable: boolean,
		private republish: () => Promise<boolean>,
		private logs?: Promise<LogReport>,
	) {
		super(app);
	}

	async onOpen(): Promise<void> {
		this.modalEl.addClass("opal-detail-modal");
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("opal-detail");

		this.renderHeader(contentEl);

		const body = contentEl.createDiv({ cls: "opal-detail-body" });

		// ── Overview: available immediately from the list's known count ──
		const overview = body.createDiv({ cls: "opal-detail-overview" });
		const numEl = overview.createDiv({ cls: "opal-detail-bignum" });
		numEl.setText(this.countsAvailable ? this.row.views.toLocaleString() : t("stats.views.unknown"));
		overview.createDiv({ cls: "opal-detail-bignum-label", text: t("stats.detail.totalViews") });

		if (!canReadAnalytics(this.settings)) {
			body.createDiv({ cls: "opal-stats-notice", text: t("stats.notConfigured") });
			return;
		}
		const { heading, recent } = this.createSection(body);
		// Reserve the basic metrics slot so Agent stats stay last even during loading or errors.
		const period = body.createDiv();
		mountLogStats(body, this.logs, [this.row.shareLink], "detail");
		const data = await readDetail(this.app.secretStorage, this.row.shareLink);
		if (!data) {
			recent.empty();
			if (data === undefined) {
				renderRepublishPrompt(recent, async () => {
					if (await this.republish() && recent.isConnected) this.close();
				});
			} else {
				recent.createDiv({ cls: "opal-detail-empty", text: t("stats.loadError") });
			}
			return;
		}
		numEl.setText(data.views.toLocaleString());
		heading.setText(t("stats.recentWindow", { days: String(data.daily.length) }));
		renderVisits(recent, data, before => readOlderVisits(this.app.secretStorage, this.row.shareLink, before));
		const controls = period.createDiv({ cls: "opal-stats-controls" });
		controls.createSpan({ text: t("stats.range") });
		const chart = period.createDiv({ attr: { "aria-live": "polite" } });
		const buttons = new Map<number, HTMLButtonElement>();
		const select = (days: 7 | 30 | 90) => {
			for (const [value, button] of buttons) {
				button.setAttribute("aria-pressed", String(value === days));
			}
			renderPeriod(chart, data, days);
		};
		for (const days of [7, 30, 90] as const) {
			if (days === 90 && data.daily.length < 90) continue;
			const button = controls.createEl("button", { text: t("stats.period", { days: String(days) }) });
			button.addEventListener("click", () => select(days));
			buttons.set(days, button);
		}
		select(30);
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private renderHeader(parent: HTMLElement): void {
		const header = parent.createDiv({ cls: "opal-detail-header" });
		header.createDiv({ cls: "opal-detail-title", text: this.row.title });

		const urlEl = header.createDiv({ cls: "opal-detail-url" });
		const linkIcon = urlEl.createSpan({ cls: "opal-detail-url-icon" });
		setIcon(linkIcon, "external-link");
		const linkText = urlEl.createSpan({ cls: "opal-detail-url-text", text: this.row.shareLink });
		const open = () => window.open(this.row.shareLink, "_blank");
		urlEl.addEventListener("click", open);
		linkText.addEventListener("click", open);

		header.createDiv({
			cls: "opal-detail-published",
			text: t("stats.detail.published", { time: formatDateTime(this.row.publishedAt) }),
		});
	}

	private createSection(parent: HTMLElement) {
		const section = parent.createDiv({ cls: "opal-detail-section" });
		const heading = section.createDiv({ cls: "opal-detail-section-title", text: t("stats.list.recent") });
		const sectionBody = section.createDiv({ cls: "opal-detail-section-body" });
		sectionBody.createDiv({ cls: "opal-detail-section-spinner opal-detail-spinner" });
		return { heading, recent: sectionBody };
	}
}
