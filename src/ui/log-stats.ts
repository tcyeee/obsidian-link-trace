import { setIcon, setTooltip } from "obsidian";
import { requestsFor, type LogReport } from "../analytics/log-sync";
import { getLanguage, t } from "../core/i18n";

export function mountLogStats(parent: HTMLElement, snapshot: Promise<LogReport> | undefined,
	links: string[], mode: "overview" | "row" | "popover" | "detail") {
	if (!snapshot) return;
	const panel = parent.createDiv({ cls: "opal-log-stats" });
	const line = panel.createDiv({ cls: "opal-log-summary" });
	setIcon(line.createSpan(), "bot");
	const label = line.createSpan({ text: t("logs.loading") });
	setTooltip(line, t("logs.hint"));
	void snapshot.then(report => {
		if (!panel.isConnected) return;
		const pages = [...new Set(links)].map(link => requestsFor(report, link)).filter(page => !!page);
		if (!pages.length) {
			if (mode === "row") panel.remove();
			else label.setText(t(report.status === "ready" ? "logs.unmatched" : "logs." + report.status));
			return;
		}
		const total = pages.reduce((n, p) => n + p.total, 0);
		const identified = pages.reduce((n, p) => n + p.identified, 0);
		label.setText(t("logs.summary", { total: total.toLocaleString(), count: identified.toLocaleString() }));
		if (mode === "row") return;
		if (report.status === "partial") panel.createDiv({ text: t("logs.partial") });
		if (mode === "overview") return;
		const agents = [...pages[0].agents].sort((a, b) => b[1].last - a[1].last);
		for (const [name, info] of mode === "popover" ? agents.slice(0, 1) : agents) {
			const entry = panel.createDiv({ cls: "opal-log-agent" });
			entry.createEl("strong", { text: name + " × " + info.count.toLocaleString() });
			const last = new Date(info.last);
			entry.createEl("time", { text: last.toLocaleString(getLanguage()), attr: { datetime: last.toISOString() } });
		}
		if (mode === "detail") panel.createDiv({ text: t("logs.hint") });
	});
}
