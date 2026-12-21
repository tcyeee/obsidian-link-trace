import { setIcon, setTooltip } from "obsidian";
import { requestsFor, type LogReport } from "../analytics/log-sync";
import { getLanguage, t } from "../core/i18n";

export function mountLogStats(parent: HTMLElement, snapshot: Promise<LogReport> | undefined,
	links: string[], mode: "overview" | "popover" | "detail") {
	if (snapshot === undefined) return;
	const panel = parent.createDiv({ cls: "opal-log-stats" });
	const line = panel.createDiv({ cls: "opal-log-summary" });
	setIcon(line.createSpan(), "bot");
	line.createEl("strong", { text: t("logs.window") });
	setTooltip(line, t("logs.hint"));
	const label = panel.createDiv({ text: t("logs.loading"), attr: { role: "status" } });
	void snapshot.then(report => {
		if (!panel.isConnected) return;
		const pages = [...new Set(links)].map(link => requestsFor(report, link)).filter(page => !!page);
		if (!pages.length) {
			label.setText(t(report.status === "ready" ? "logs.unmatched" : "logs." + report.status));
			return;
		}
		const count = pages.reduce((n, page) => n + page.count, 0);
		const last = pages.reduce((ms, page) => Math.max(ms, page.last), 0);
		const stamp = (ms: number) => ms ? new Date(ms).toLocaleString(getLanguage()) : "—";
		label.setText(t("logs.summary", { count: count.toLocaleString(), time: stamp(last) }));
		if (report.status === "partial") panel.createDiv({ text: t("logs.partial") });
		if (mode !== "detail") return;
		for (const [name, info] of [...pages[0].agents].sort((a, b) => b[1].last - a[1].last)) {
			const entry = panel.createDiv({ cls: "opal-log-agent" });
			entry.createEl("strong", { text: name + " × " + info.count.toLocaleString() });
			entry.createEl("time", { text: stamp(info.last), attr: { datetime: new Date(info.last).toISOString() } });
		}
	});
}
