import { Modal, Notice, Setting, type SettingGroupItem } from "obsidian";
import type ShareOnlinePlugin from "../../main";
import {
	activeLogs, connectLogs, inspectLogs, LogCheckError, logSource, sourceBucket, validateLogBucket,
	type LogDiagnostic, type LogIssue, type LogStep,
} from "../analytics/log-config";
import { t } from "../core/i18n";
import { getStore } from "../publish/storage";

function operations(cos: boolean): Record<LogStep, string> {
	return {
		config: cos ? "GET Bucket logging" : "oss:GetBucketLogging",
		sourceAcl: cos ? "cos:GetBucketACL" : "oss:GetBucketAcl",
		acl: cos ? "cos:GetBucketACL" : "oss:GetBucketAcl",
		list: cos ? "cos:GetBucket" : "oss:ListObjects",
		download: cos ? "cos:GetObject" : "oss:GetObject",
		delivery: cos ? "PUT Bucket logging" : "oss:PutBucketLogging",
	};
}

function causeHint({ code = "", status }: LogDiagnostic) {
	if (code === "SignatureDoesNotMatch") return "signature";
	if (code === "InvalidAccessKeyId" || code === "AccessKeyDisabled") return "key";
	if (code === "RequestTimeTooSkewed") return "clock";
	if (code === "NoSuchBucket") return "bucket";
	if (code === "PermanentRedirect" || code === "AuthorizationHeaderMalformed" || status === 301) return "region";
	if (code === "NoSuchKey") return "file";
	if (/Timeout|^E(CONN|TIMEDOUT|NOTFOUND|AI_AGAIN|HOST|NET)|DNS|Network|CERT|TLS|^(Request|Response)Error$/i.test(code)) return "network";
	if (code === "AccessDenied" || code === "AccessForbidden") return "denied";
	if (status && status >= 500) return "service";
	return undefined;
}

// Copy only the same metadata shown on screen, never bucket names, object keys or SDK messages.
function logDiagnosticLines(issue: LogIssue, cos: boolean, details: LogDiagnostic = {}) {
	const action: Partial<Record<LogIssue, string>> = operations(cos);
	return [
		action[issue === "response" ? "config" : issue],
		details.status && "HTTP " + details.status,
		details.code && "Code " + details.code,
		details.ecCode && "EC " + details.ecCode,
		details.requestId && "RequestId " + details.requestId,
	].filter(Boolean).join("\n");
}

// Keep guidance visible in settings after the setup modal closes.
export function showLogHelp(root: HTMLElement, issue: LogIssue, cos: boolean, details?: LogDiagnostic) {
	root.empty();
	const panel = root.createDiv({ cls: "opal-log-help", attr: { role: "alert" } });
	panel.createEl("strong", { text: t("logs.help.title", { reason: t("logs.problem." + issue) }) });
	const lines = logDiagnosticLines(issue, cos, details);
	if (lines) panel.createEl("code", { cls: "opal-log-diagnostic", text: lines });
	const copy = panel.createEl("button", { text: t("logs.copy") });
	const text = [(cos ? "COS" : "OSS") + " · " + t("logs.problem." + issue), lines].filter(Boolean).join("\n");
	copy.addEventListener("click", async () => {
		try {
			await navigator.clipboard.writeText(text);
			copy.setText(t("logs.copied"));
		} catch { copy.setText(t("logs.copyFailed")); }
	});
	const steps = panel.createEl("ol");
	const provider = cos ? "cos" : "oss";
	const hint = !cos && details ? causeHint(details) : undefined;
	const step = (key: string) => steps.createEl("li", { text: t("logs.help." + key) });
	if (hint) step("cause." + hint);
	if (!hint || hint === "denied") {
		const specific = issue === "config" || issue === "delivery" ? "." + provider : "";
		step(issue + specific);
		if (!cos && issue === "delivery") step("role");
		else if (issue === "format" || issue === "size") step("check.files");
		else if (issue === "changed") step("check.reconnect");
		else if (issue === "sameBucket" || issue === "private" || issue === "owner" || issue === "acl" || issue === "delivery") step("check.target");
		else if (!hint && ["settings", "config", "list", "download"].includes(issue)) step("check." + provider);
	}
	logGuide(panel, cos);
}

function logGuide(root: HTMLElement, cos: boolean) {
	root.createEl("a", {
		text: t("logs.help.docs", { provider: cos ? "COS" : "OSS" }),
		href: cos ? "https://cloud.tencent.com/document/product/436/37414" : "https://help.aliyun.com/zh/oss/user-guide/logging",
		attr: { target: "_blank", rel: "noopener noreferrer" },
	});
}

class LogSetup extends Modal {
	constructor(private plugin: ShareOnlinePlugin, private update: () => void,
		private report: (issue?: LogIssue, details?: LogDiagnostic) => void) {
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
		const cos = s.storageProvider === "tencent";
		const progress = (step: LogStep) => t("logs.step." + step) + " · " + operations(cos)[step];
		const retry = () => void this.check();
		const help = (container: HTMLElement, error: unknown) => {
			const { issue, diagnostic } = error instanceof LogCheckError ? error : new LogCheckError("settings");
			this.report(issue, diagnostic);
			showLogHelp(container, issue, cos, diagnostic);
			container.createEl("button", { text: t("logs.retry") }).addEventListener("click", retry);
		};
		root.createEl("p", { text: t("logs.source", { bucket: sourceBucket(s) || "—", region: (cos ? s.cosRegion : s.ossRegion) || "—" }) });
		const status = root.createEl("p", { text: progress("config"), attr: { role: "status" } });
		try {
			const source = getStore(s);
			if (!source.isConfigured) throw new LogCheckError("settings");
			const existing = await inspectLogs(source);
			if (!root.isConnected) return;
			if (existing) validateLogBucket(s, existing.bucket);
			status.setText(existing ? t("logs.existing", { target: existing.bucket + "/" + existing.prefix }) : t("logs.new"));
			let bucket = existing?.bucket ?? "";
			if (!existing) {
				new Setting(root).setName(t("logs.target")).setDesc(t("logs.targetHint"))
					.addText(input => input.setPlaceholder(s.storageProvider === "tencent" ? "logs-1250000000" : "my-private-logs")
						.onChange(value => { bucket = value.trim(); }));
				root.createEl("p", { text: t(cos ? "logs.cos" : "logs.help.role") });
				if (!cos) logGuide(root, false);
			}
			root.createEl("p", { text: t("logs.privacy") });
			const error = root.createDiv({ attr: { role: "status" } });
			if (!existing) error.createEl("button", { text: t("logs.retry") }).addEventListener("click", retry);
			let probe = true;
			new Setting(root).addButton(button => button.setButtonText(t(existing ? "logs.connect" : "logs.enable"))
				.setCta().onClick(async () => {
					button.setDisabled(true);
					this.report();
					error.empty();
					try {
						const { config, sample } = await connectLogs(s, existing, bucket, probe, step => error.setText(progress(step)));
						if (logSource(this.plugin.settings) !== config.source) throw new LogCheckError("changed");
						try {
							await this.plugin.setAgentLogs(config);
						} catch {
							error.setText(t("logs.localFailed"));
							error.createEl("button", { text: t("logs.retry") }).addEventListener("click", retry);
							return;
						}
						new Notice(t("logs.result." + sample), 8000);
						this.update();
						this.close();
					} catch (e) {
						const issue = e instanceof LogCheckError ? e.issue : "settings";
						help(error, e);
						// One missing or malformed sample must not block access to other files.
						if (existing && ["size", "format", "download"].includes(issue)) {
							probe = false;
							button.setButtonText(t("logs.skipSample"));
						}
						button.setDisabled(issue === "changed" || issue === "delivery");
					}
				}));
		} catch (error) {
			status.empty();
			help(root.createDiv(), error);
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
			const report = (issue?: LogIssue, details?: LogDiagnostic) => {
				if (issue) showLogHelp(feedback, issue, plugin.settings.storageProvider === "tencent", details);
				else feedback.empty();
			};
			let opened = false;
			if (active) {
				void plugin.logs.latest()?.then(result => {
					if (!opened && feedback.isConnected && result.issue) report(result.issue, result.diagnostic);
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
