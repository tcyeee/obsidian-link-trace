import { afterEach, expect, it, vi } from "vitest";
import { setLanguage } from "../core/i18n";
import type { LogDiagnostic, LogIssue } from "../analytics/log-config";
import { showLogHelp } from "./log-settings";

afterEach(() => { setLanguage("zh"); vi.unstubAllGlobals(); });

function help(issue: LogIssue, cos: boolean, details?: LogDiagnostic, onCopy?: (action: () => void) => void,
	onFeedback?: (text: string) => void) {
	const content: string[] = [];
	const element = {
		addEventListener(_event: string, action: () => void) { onCopy?.(action); },
		setText(text: string) { onFeedback?.(text); },
		empty() { content.length = 0; },
		createDiv() { return element; },
		createEl(_tag: string, options?: { text?: string; href?: string }) {
			if (options?.text) content.push(options.text);
			if (options?.href) content.push(options.href);
			return element;
		},
	};
	showLogHelp(element as unknown as HTMLElement, issue, cos, details);
	return content.join("\n");
}

it("shows the correct bucket permissions and official guide for each provider", () => {
	expect(help("config", false)).toContain("oss:GetBucketLogging");
	expect(help("config", true)).toContain("GET Bucket logging");
	expect(help("list", false)).toContain("oss:ListObjects");
	expect(help("list", true)).toContain("cos:GetBucket");
	expect(help("download", true)).toContain("cos:GetObject");
	expect(help("download", false)).toContain("oss:GetObject");
	expect(help("download", false)).toContain("https://help.aliyun.com/");
	expect(help("download", true)).toContain("https://cloud.tencent.com/");
});

it("renders translated troubleshooting steps for every failure in both languages", () => {
	const issues: LogIssue[] = ["config", "sourceAcl", "settings", "target", "sameBucket", "owner", "response", "acl", "private", "list", "download", "format", "size", "changed", "delivery"];
	for (const lang of ["zh", "en"] as const) {
		setLanguage(lang);
		for (const issue of issues) {
			for (const cos of [true, false]) {
				const text = help(issue, cos);
				expect(text).toContain(lang === "zh" ? "排查帮助" : "Troubleshooting");
				expect(text).not.toMatch(/logs\.\w+|\{\w+\}/);
			}
		}
	}
});

it("separates OSS setup authorization from reads, signing errors and transport failures", () => {
	const denied = help("config", false, { status: 403, code: "AccessDenied", requestId: "5FF16B65F05BC932307A3C3C", ecCode: "0003-00000001" });
	expect(denied).toContain("oss:GetBucketLogging\nHTTP 403\nCode AccessDenied\nEC 0003-00000001\nRequestId 5FF16B65F05BC932307A3C3C");
	expect(denied).toContain("复制诊断信息");
	expect(denied).toContain("权限诊断");
	expect(denied).not.toContain("AliyunOSSLoggingDefaultRole");
	expect(help("delivery", false)).toContain("AliyunOSSLoggingDefaultRole");
	expect(help("delivery", true)).not.toContain("AliyunOSSLoggingDefaultRole");
	expect(help("config", false, { code: "SignatureDoesNotMatch", status: 403 })).toContain("签名不匹配");
	expect(help("config", false, { code: "ResponseTimeoutError" })).toContain("DNS");
	expect(help("config", false, { code: "ENOTFOUND" })).not.toContain("权限");
	expect(help("response", false)).toContain("BucketLoggingStatus");
	expect(help("sameBucket", false)).toContain("只改目录前缀");
	expect(help("sameBucket", false)).not.toContain("名称无效");
	expect(help("settings", false)).not.toContain("GetBucketLogging");
});

it("copies only the failed step, operation and diagnostic identifiers on demand", async () => {
	const writeText = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("navigator", { clipboard: { writeText } });
	const feedback = vi.fn();
	let click: () => void;
	help("sourceAcl", false, { status: 403, code: "AccessDenied" }, handler => { click = handler; }, feedback);
	expect(writeText).not.toHaveBeenCalled();
	expect(click()).toBeUndefined();
	await Promise.resolve();
	expect(writeText).toHaveBeenCalledExactlyOnceWith("OSS · 无法读取发布桶 ACL\noss:GetBucketAcl\nHTTP 403\nCode AccessDenied");
	expect(feedback).toHaveBeenLastCalledWith("已复制");

	writeText.mockRejectedValueOnce(new Error("denied"));
	expect(click()).toBeUndefined();
	await Promise.resolve();
	expect(feedback).toHaveBeenLastCalledWith("复制失败，请手动选择诊断信息");
});
