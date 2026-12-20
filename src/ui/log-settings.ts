import { Modal, Notice, Setting, type SettingGroupItem } from "obsidian";
import type ShareOnlinePlugin from "../../main";
import { activeLogs, connectLogs, inspectLogs, LogCheckError, logSource, sourceBucket, type LogIssue } from "../analytics/log-config";
import { t } from "../core/i18n";
import { getStore } from "../publish/storage";

// Keep guidance visible in settings after the setup modal closes.
export function showLogHelp(root: HTMLElement, issue: LogIssue, cos: boolean) {
	root.empty();
	const panel = root.createDiv({ cls: "opal-log-help", attr: { role: "alert" } });
	panel.createEl("strong", { text: t("logs.help.title", { reason: t("logs.problem." + issue) }) });
	const steps = panel.createEl("ol");
	const provider = cos ? "cos" : "oss";
	const action = {
		acl: cos ? "cos:GetBucketACL" : "oss:GetBucketAcl",
		list: cos ? "cos:GetBucket" : "oss:ListObjects",
		download: cos ? "cos:GetObject" : "oss:GetObject",
	};
	const permission = issue === "acl" || issue === "list" || issue === "download" ? action[issue] : "";
	const specific = issue === "config" || issue === "delivery" ? "." + provider : "";
	steps.createEl("li", { text: t("logs.help." + issue + specific, { permission }) });
	const followUp = issue === "format" || issue === "size" ? "files"
		: issue === "private" || issue === "acl" || issue === "delivery" ? "target"
		: issue === "changed" ? "reconnect" : provider;
	steps.createEl("li", { text: t("logs.help.check." + followUp) });
	panel.createEl("a", {
		text: t("logs.help.docs", { provider: provider.toUpperCase() }),
		href: cos ? "https://cloud.tencent.com/document/product/436/37414" : "https://help.aliyun.com/zh/oss/user-guide/logging",
		attr: { target: "_blank", rel: "noopener noreferrer" },
	});
}

class LogSetup extends Modal {
	constructor(private plugin: ShareOnlinePlugin, private update: () => void,
		private report: (issue?: LogIssue) => void) {
		super(plugin.app);
	}

	onOpen() {
		this.setTitle(t("logs.title"));
		return this.check();
	}

	private async check() {
		const s = { ...this.plugin.settings };
		const root = this.contentEl;
		root.empty();
		this.report();
		const help = (container: HTMLElement, issue: LogIssue) => {
			this.report(issue);
			showLogHelp(container, issue, s.storageProvider === "tencent");
			container.createEl("button", { text: t("logs.retry") })
				.addEventListener("click", () => void this.check());
		};
		root.createEl("p", { text: t("logs.source", { bucket: sourceBucket(s) }) });
		const status = root.createEl("p", { text: t("logs.checking"), attr: { role: "status" } });
		try {
			const source = getStore(s);
			if (!source.isConfigured) {
				status.empty();
				help(root.createDiv(), "config");
				return;
			}
			const existing = await inspectLogs(source);
			if (!root.isConnected) return;
			status.setText(existing ? t("logs.existing", { target: existing.bucket + "/" + existing.prefix }) : t("logs.new"));
			let bucket = existing?.bucket ?? "";
			if (!existing) {
				new Setting(root).setName(t("logs.target")).setDesc(t("logs.targetHint"))
					.addText(input => input.setPlaceholder(s.storageProvider === "tencent" ? "logs-1250000000" : "my-private-logs")
						.onChange(value => { bucket = value.trim(); }));
				if (s.storageProvider === "tencent") root.createEl("p", { text: t("logs.cos") });
			}
			root.createEl("p", { text: t("logs.privacy") });
			const error = root.createDiv();
			let probe = true;
			new Setting(root).addButton(button => button.setButtonText(t(existing ? "logs.connect" : "logs.enable"))
				.setCta().onClick(async () => {
					button.setDisabled(true);
					error.setText(t("logs.checking"));
					try {
						const config = await connectLogs(s, existing, bucket, probe);
						if (logSource(this.plugin.settings) !== config.source) throw new LogCheckError("changed");
						try {
							await this.plugin.setAgentLogs(config);
						} catch {
							error.setText(t("logs.localFailed"));
							return;
						}
						this.update();
						this.close();
					} catch (e) {
						const issue = e instanceof LogCheckError ? e.issue : "config";
						help(error, issue);
						// One missing or malformed sample must not block access to other files.
						if (existing && ["size", "format", "download"].includes(issue)) {
							probe = false;
							button.setButtonText(t("logs.skipSample"));
						}
						button.setDisabled(issue === "changed" || issue === "delivery");
					}
				}));
		} catch {
			status.empty();
			help(root.createDiv(), "config");
		}
	}
}

export function logSettings(plugin: ShareOnlinePlugin, update: () => void): SettingGroupItem {
	const active = activeLogs(plugin.settings);
	return {
		name: t("logs.title"),
		desc: active ? t("logs.connected", { target: active.bucket + "/" + active.prefix }) : t("logs.about"),
		render: (setting: Setting) => {
			const feedback = setting.infoEl.createDiv();
			const report = (issue?: LogIssue) => {
				if (issue) showLogHelp(feedback, issue, plugin.settings.storageProvider === "tencent");
				else feedback.empty();
			};
			let opened = false;
			if (active) {
				void plugin.logs.latest()?.then(result => {
					if (!opened && feedback.isConnected && result.issue) report(result.issue);
				});
			}
			setting.addButton(btn => btn.setButtonText(t("logs.setup")).onClick(() => {
				const s = plugin.settings;
				if (s.storageProvider === "none") {
					new Notice(t("logs.configure"));
					return;
				}
				opened = true;
				new LogSetup(plugin, update, report).open();
			}));
			if (plugin.settings.agentLogs) {
				setting.addButton(btn => btn.setButtonText(t("logs.disconnect")).onClick(async () => {
					try {
						await plugin.setAgentLogs(undefined);
						update();
						new Notice(t("logs.disconnected"));
					} catch { new Notice(t("logs.saveFailed")); }
				}));
			}
		},
	};
}
