import { afterEach, expect, it } from "vitest";
import { setLanguage } from "../core/i18n";
import type { LogIssue } from "../analytics/log-config";
import { showLogHelp } from "./log-settings";

afterEach(() => setLanguage("zh"));

function help(issue: LogIssue, cos: boolean) {
	const content: string[] = [];
	const element = {
		empty() { content.length = 0; },
		createDiv() { return element; },
		createEl(_tag: string, options?: { text?: string; href?: string }) {
			if (options?.text) content.push(options.text);
			if (options?.href) content.push(options.href);
			return element;
		},
	};
	showLogHelp(element as unknown as HTMLElement, issue, cos);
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
	const issues: LogIssue[] = ["config", "acl", "private", "list", "download", "format", "size", "changed", "delivery"];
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
