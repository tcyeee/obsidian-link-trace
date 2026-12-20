import { describe, expect, it } from "vitest";
import { gzipSync } from "zlib";
import { classifyAgent, parseLog } from "./access-log";

const oss = '192.0.2.1 - - [03/Jan/2021:14:59:49 +0800] "GET /notes/abc?x=1 HTTP/1.0" 200 999131 127 "http://example.com" "Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)" "site.oss-cn-hangzhou.aliyuncs.com" "5FF1" "true" "165" "GetObject" "site" "notes/abc" 999131 88 "-" 302 "165" - "cdn" "standard"';
const cos = ["1", "site", "ap-beijing", "2021-01-03T06:59:49Z", "example.com", "GetObject", "192.0.2.1",
	"-", "-", "0", "0", "/notes/abc?x=1", "get", "Claude-User/1.0", "200 OK", "0", "SUCCESS"].join("\t");

describe("bucket log formats", () => {
	it("reads quoted OSS fields, preserves the UTC offset and groups matching requests", () => {
		const data = Buffer.from([oss, oss, oss.replace("ChatGPT-User", "Unknown"), "truncated"].join("\n"));
		const rows = parseLog(data, false, "site", "notes");
		expect(rows).toMatchObject([
			{ page: "abc", agent: "ChatGPT-User", count: 2, last: Date.parse("2021-01-03T06:59:49Z") },
			{ page: "abc", agent: "", count: 1 },
		]);
		expect(JSON.stringify(rows)).not.toMatch(/192\.0|example|Mozilla|x=1/);
	});
	it("reads gzip and plain COS files, excluding failures, HEAD, assets and other buckets", () => {
		const data = Buffer.from([cos, cos.replace("200 OK", "403"), cos.replace("get", "head"),
			cos.replace("abc", "abc/images/test.jpg"), cos.replace("site", "other"),
			cos.replace("notes", "other"), cos.replace("abc", "abc%2Fimage")].join("\r\n"));
		expect(parseLog(gzipSync(data), true, "site", "notes")).toEqual(parseLog(data, true, "site", "notes"));
		expect(parseLog(data, true, "site", "notes")).toMatchObject([
			{ page: "abc", agent: "Claude-User", count: 1, last: Date.parse("2021-01-03T06:59:49Z") },
		]);
	});
	it("does not assign failed or unrelated OSS requests to a page", () => {
		const data = Buffer.from([oss.replace("200", "404"), oss.replace("GET", "HEAD"),
			oss.replace("GetObject", "GetObjectAcl"), oss.replace('"site"', '"else"'),
			oss.replace('"notes/abc"', '"notes/abc/images/cat.png"')].join("\n"));
		expect(parseLog(data, false, "site", "notes")).toEqual([]);
	});
	it("rejects unreadable logs rather than reporting zero", () => {
		expect(() => parseLog(Buffer.from("invalid"), true, "site", "notes")).toThrow();
		expect(() => parseLog(Buffer.from([31, 139]), true, "site", "notes")).toThrow();
	});
	it("distinguishes self-reported AI agents, crawlers and generic HTTP libraries", () => {
		expect(classifyAgent("Mozilla GPTBot/1.0")).toBe("GPTBot");
		expect(classifyAgent("python-requests/2.0")).toBe("python-requests");
		expect(classifyAgent("CURL/7")).toBe("curl");
		expect(classifyAgent("notcurl/7")).toBe("");
		expect(classifyAgent("Mozilla/5.0 Chrome/137")).toBe("");
	});
});
