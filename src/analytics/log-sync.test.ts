import { beforeEach, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import { gzipSync } from "zlib";
import { DEFAULT_SETTINGS, type ShareOnlineSettings } from "../ui/settings";
import { getStore } from "../publish/storage";
import { activeLogs, connectLogs, inspectLogs, logSource } from "./log-config";
import { LogReader, requestsFor } from "./log-sync";

const { request, acl, list, get, ossRequest } = vi.hoisted(() => ({
	request: vi.fn(), acl: vi.fn(), list: vi.fn(), get: vi.fn(), ossRequest: vi.fn(),
}));
vi.mock("obsidian", async (original) => ({
	...await original<typeof import("obsidian")>(), requestUrl: request,
}));
vi.mock("ali-oss", () => ({ default: class {
	getBucketACL = acl;
	list = list;
	get = get;
	request = ossRequest;
} }));

const empty = "<BucketLoggingStatus/>";
const enabled = "<BucketLoggingStatus><LoggingEnabled><TargetBucket>my-logs</TargetBucket>" +
	"<TargetPrefix>prefix/</TargetPrefix></LoggingEnabled></BucketLoggingStatus>";
const access = "<Owner><ID>100</ID></Owner><AccessControlList><Grant><Grantee><ID>100</ID></Grantee>" +
	"<Permission>FULL_CONTROL</Permission></Grant></AccessControlList>";
const appMock = () => {
	let cache: unknown;
	return {
		loadLocalStorage: () => cache,
		saveLocalStorage: vi.fn((_key: string, value: unknown) => { cache = value; }),
	} as unknown as App;
};
function fixture(cos = false) {
	const s: ShareOnlineSettings = {
		...DEFAULT_SETTINGS, analyticsProvider: "link-trace", storageProvider: cos ? "tencent" : "aliyun",
		cosRegion: "ap-test", cosBucket: "site-123", cosSecretId: "id", cosSecretKey: "secret", cosDomain: "https://notes.test",
		ossRegion: "oss-test", ossBucket: "site", ossAccessKeyId: "id", ossAccessKeySecret: "secret", ossDomain: "https://notes.test",
	};
	s.agentLogs = { source: logSource(s), bucket: "my-logs", prefix: "prefix/" };
	return s;
}

beforeEach(() => {
	vi.resetAllMocks();
	acl.mockResolvedValue({ acl: "private", owner: { id: "123" } });
	ossRequest.mockResolvedValue({ data: Buffer.from(enabled) });
	list.mockResolvedValue({ objects: [] });
});

it("stays off by default and scopes opt-in to the publishing bucket and provider", () => {
	const s = fixture();
	const reader = new LogReader(appMock(), () => s);
	s.analyticsProvider = "off";
	expect(reader.read()).toBeUndefined();
	expect(s.agentLogs).toBeDefined();
	s.analyticsProvider = "link-trace";
	expect(activeLogs(s)).toBe(s.agentLogs);
	s.ossBucket = "other";
	expect(activeLogs(s)).toBeUndefined();
	s.agentLogs = undefined;
	expect(new LogReader(appMock(), () => s).read()).toBeUndefined();
	expect(ossRequest).not.toHaveBeenCalled();
});

it.each([
	'<?xml version="1.0" encoding="UTF-8"?>\n<BucketLoggingStatus>\n  <LoggingEnabled />\n</BucketLoggingStatus>\n',
	'<BucketLoggingStatus xmlns="http://doc.oss-cn-hangzhou.aliyuncs.com"><LoggingEnabled/></BucketLoggingStatus>',
	"<BucketLoggingStatus><LoggingEnabled>\n</LoggingEnabled></BucketLoggingStatus>",
])("recognizes empty OSS LoggingEnabled without writing a rule (%#)", async xml => {
	ossRequest.mockResolvedValueOnce({ data: Buffer.from(xml) });
	await expect(inspectLogs(getStore(fixture()))).resolves.toBeNull();
	expect(ossRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: "GET", subres: "logging" }));
});

it.each([
	"<LoggingEnabled /><Unknown/>",
	"<LoggingEnabled><TargetPrefix>prefix/</TargetPrefix></LoggingEnabled>",
	"<LoggingEnabled><TargetBucket/></LoggingEnabled>",
	"<LoggingEnabled>",
])("rejects incomplete logging responses before enabling delivery (%#)", async inner => {
	ossRequest.mockResolvedValueOnce({ data: Buffer.from(`<BucketLoggingStatus>${inner}</BucketLoggingStatus>`) });
	await expect(connectLogs(fixture(), null, "my-logs")).rejects.toThrow("logs.response");
	expect(ossRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: "GET" }));
});

it("discovers existing logging, decodes prefixes, and connects without writing", async () => {
	const s = fixture();
	const custom = enabled.replace("prefix/", "foo&amp;bar/")
		.replace("</LoggingEnabled>", "<LoggingRole>CustomRole</LoggingRole></LoggingEnabled>");
	ossRequest.mockResolvedValue({ data: Buffer.from(custom) });
	const target = await inspectLogs(getStore(s));
	expect(target).toEqual({ bucket: "my-logs", prefix: "foo&bar/" });
	expect(await connectLogs(s, target, "my-logs")).toMatchObject({ config: target, sample: "waiting" });
	expect(ossRequest.mock.calls.map(([p]) => p.method)).toEqual(["GET", "GET"]);
});

it("blocks same-bucket delivery before listing files and distinguishes malformed names", async () => {
	const s = fixture();
	const rule = { bucket: s.ossBucket, prefix: "private-directory/" };
	await expect(connectLogs(s, rule, rule.bucket)).rejects.toThrow("logs.sameBucket");
	await expect(connectLogs(s, null, "https://logs/")).rejects.toThrow("logs.target");
	expect(acl).not.toHaveBeenCalled();
	expect(list).not.toHaveBeenCalled();
	expect(ossRequest).not.toHaveBeenCalled();
});

it("only enables OSS logging for a separate, verified private bucket after a second check", async () => {
	const s = fixture();
	ossRequest.mockResolvedValue({ data: Buffer.from('<?xml version="1.0"?>\n<BucketLoggingStatus></BucketLoggingStatus>') });
	await expect(connectLogs(s, null, "site")).rejects.toThrow("logs.sameBucket");
	acl.mockResolvedValueOnce({ acl: "public-read", owner: { id: "123" } });
	await expect(connectLogs(s, null, "my-logs")).rejects.toThrow("logs.private");
	acl.mockResolvedValueOnce({ acl: "private", owner: { id: "456" } });
	await expect(connectLogs(s, null, "my-logs")).rejects.toThrow("logs.owner");
	expect(ossRequest).not.toHaveBeenCalled();
	const steps: string[] = [];
	const result = await connectLogs(s, null, "my-logs", true, step => steps.push(step));
	expect(result.sample).toBe("waiting");
	expect(steps).toEqual(["acl", "sourceAcl", "list", "config", "delivery"]);
	expect(ossRequest).toHaveBeenLastCalledWith(expect.objectContaining({
		bucket: "site", method: "PUT", subres: "logging", content: enabled.replace("prefix/", "link-trace/site/")
			.replace("</LoggingEnabled>", "<LoggingRole>AliyunOSSLoggingDefaultRole</LoggingRole></LoggingEnabled>"),
	}));
});

it("fails closed for changed, denied and unrecognized logging settings", async () => {
	const s = fixture();
	await expect(connectLogs(s, null, "my-logs")).rejects.toThrow("logs.changed");
	ossRequest.mockRejectedValueOnce(new Error("AccessDenied"));
	await expect(connectLogs(s, null, "my-logs")).rejects.toThrow();
	ossRequest.mockResolvedValueOnce({ data: Buffer.from("<BucketLoggingStatus><Unknown/></BucketLoggingStatus>") });
	await expect(connectLogs(s, null, "my-logs")).rejects.toThrow("logs.response");
	expect(ossRequest.mock.calls.every(([p]) => p.method === "GET")).toBe(true);
});

it("signs COS configuration calls, disallows public grants and sends Content-MD5", async () => {
	const s = fixture(true);
	const ok = (text: string) => ({ status: 200, text });
	request.mockResolvedValueOnce(ok(access.replace("<ID>100</ID></Grantee>", "<URI>AllUsers</URI></Grantee>")));
	await expect(connectLogs(s, null, "dest-123")).rejects.toThrow("logs.private");
	request.mockResolvedValueOnce(ok(access)).mockResolvedValueOnce(ok(access))
		.mockResolvedValueOnce(ok("<ListBucketResult/>")).mockResolvedValueOnce(ok(empty)).mockResolvedValueOnce(ok(""));
	await connectLogs(s, null, "dest-123");
	expect(request.mock.lastCall?.[0].body).not.toContain("LoggingRole");
	expect(request).toHaveBeenLastCalledWith(expect.objectContaining({
		url: "https://site-123.cos.ap-test.myqcloud.com/?logging=", method: "PUT",
		headers: expect.objectContaining({ Authorization: expect.stringContaining("q-url-param-list=logging"),
			"Content-MD5": expect.any(String) }),
		body: expect.stringContaining("<TargetBucket>dest-123</TargetBucket>"),
	}));
});

it("downloads COS gzip once, merges concurrent reads, joins by URL and clears local state", async () => {
	const s = fixture(true);
	const app = appMock();
	const reader = new LogReader(app, () => s);
	const data = gzipSync(["1", "site-123", "ap-test", new Date().toISOString(), "notes.test", "GetObject",
		"192.0.2.1", "-", "-", "0", "0", "/notes/abc", "GET", "ChatGPT-User", "200"].join("\t"));
	const file = "prefix/2026/12/20/abc_12_0.gz";
	request.mockImplementation(async ({ url }) => {
		if (url.endsWith("?logging=")) return { status: 200, text: enabled };
		if (url.includes("max-keys=")) return { status: 200,
			text: `<ListBucketResult><Contents><Key>${file}</Key><ETag>abc</ETag><Size>119</Size></Contents></ListBucketResult>` };
		expect(url).toBe("https://my-logs.cos.ap-test.myqcloud.com/" + file);
		return { status: 200, arrayBuffer: data };
	});
	const first = reader.read();
	expect(reader.read(true)).toBe(first);
	const report = await first;
	expect(report.status).toBe("ready");
	expect(requestsFor(report, "https://notes.test/notes/abc#h")).toMatchObject({ count: 1, last: expect.any(Number) });
	expect(requestsFor(report, "https://other.test/notes/abc")).toBeUndefined();
	expect(requestsFor(report, "https://notes.test/notes/nothing")?.count).toBe(0);
	expect((await reader.read(true)).pages.get("abc")?.count).toBe(1);
	expect(request.mock.calls.filter(([p]) => p.url.endsWith(".gz"))).toHaveLength(1);
	expect(JSON.stringify(app.loadLocalStorage(""))).not.toMatch(/192.0.2.1|secret/);
	reader.reset(true);
	expect(app.loadLocalStorage("")).toBeNull();
});

it("ignores browsers and generic HTTP clients in cached summaries from older versions", async () => {
	const app = appMock();
	const reader = new LogReader(app, () => fixture());
	list.mockResolvedValue({ objects: [{ name: "prefix/site2026-12-20-00-00-00-a", size: 10, etag: "test" }] });
	get.mockResolvedValue({ content: Buffer.alloc(0) });
	await reader.read();
	const cache = app.loadLocalStorage("") as { files: Record<string, unknown[]> };
	const now = Date.now();
	const row = { page: "abc", day: Math.floor(now / 86400000), count: 1, last: now };
	Object.values(cache.files)[0].push({ ...row, agent: "" }, { ...row, agent: "curl" },
		{ ...row, agent: "GPTBot", last: now - 60000 }, { ...row, agent: "Claude-User", last: now - 30000 });
	const page = (await reader.read(true)).pages.get("abc");
	expect(page).toMatchObject({ count: 2, last: now - 30000 });
	expect([...page.agents.keys()]).toEqual(["GPTBot", "Claude-User"]);
	expect(get).toHaveBeenCalledOnce();
});

it("refetches only corrupt cache entries and merges valid counts by agent and latest visit", async () => {
	const app = appMock();
	const s = fixture();
	const reader = new LogReader(app, () => s);
	const objects = ["a", "b"].map(suffix => ({ name: "prefix/site2026-12-20-00-00-00-" + suffix, size: 10, etag: "x" }));
	list.mockResolvedValue({ objects });
	const key = (i: number) => JSON.stringify([objects[i].name, "x", 10]);
	const last = Date.now();
	const row = { page: "abc", agent: "GPTBot", day: Math.floor(last / 86400000), count: 2, last };
	const { source, bucket, prefix } = s.agentLogs;
	app.saveLocalStorage("", {
		scope: JSON.stringify([source, bucket, prefix, [s.ossPrefix, s.ossDomain]]),
		files: { [key(0)]: [row, { ...row, count: 1, last: last - 1000 }], [key(1)]: [{ ...row, count: "2" }] },
	});
	get.mockResolvedValue({ content: Buffer.alloc(0) });
	const page = (await reader.read()).pages.get("abc");
	expect(get).toHaveBeenCalledExactlyOnceWith(objects[1].name);
	expect(page).toMatchObject({ count: 3, last });
	expect(page.agents.get("GPTBot")).toEqual({ count: 3, last });
});

it("handles pagination, late arrivals, replacements, expired dates and failed file retries", async () => {
	const s = fixture();
	const reader = new LogReader(appMock(), () => s);
	const day = new Date().toISOString().slice(0, 10);
	const file = (suffix: string, etag = "abc") => ({
		name: `prefix/site${day}-01-02-03-${suffix}`, size: 100, etag,
	});
	const content = (date: string) => Buffer.from(`1 - - [${date}] "GET /notes/abc HTTP/1.0" 200 11 0 "-" "GPTBot/1.0" "site" "req" "true" "id" "GetObject" "site" "notes/abc" 11`);
	const stamp = new Date().toUTCString().slice(5, 25).replace(/ /g, "/").replace(/\/(\d\d:)/, ":$1") + " +0000";
	get.mockResolvedValue({ content: content(stamp) });
	expect((await reader.read()).status).toBe("empty");
	list.mockResolvedValueOnce({ objects: [file("b")], isTruncated: true, nextMarker: "mark" })
		.mockResolvedValueOnce({ objects: [file("c")] });
	get.mockRejectedValueOnce(new Error("temporary"));
	expect((await reader.read(true)).status).toBe("partial");
	expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ marker: "mark" }), {});
	list.mockResolvedValue({ objects: [file("a"), file("b"), file("c")] });
	expect((await reader.read(true)).pages.get("abc")?.count).toBe(3);
	expect(get).toHaveBeenCalledTimes(4);
	list.mockResolvedValue({ objects: [file("a", "changed"), file("b"), file("c")] });
	get.mockResolvedValueOnce({ content: content("01/Jan/2000:00:00:00 +0000") });
	expect((await reader.read(true)).pages.get("abc")?.count).toBe(2);
	ossRequest.mockResolvedValue({ data: Buffer.from(empty) });
	expect((await reader.read(true)).status).toBe("changed");
	list.mockRejectedValue(new Error("denied"));
	ossRequest.mockResolvedValue({ data: Buffer.from(enabled) });
	expect((await reader.read(true)).status).toBe("failed");
});

it("continues a bounded backfill on refresh, without downloading oversized files", async () => {
	const reader = new LogReader(appMock(), () => fixture());
	const objects = Array.from({ length: 65 }, (_, i) => ({
		name: `prefix/site2026-12-20-00-00-00-${i}`, size: 10, etag: "test",
	}));
	list.mockResolvedValue({ objects });
	get.mockResolvedValue({ content: Buffer.alloc(0) });
	expect((await reader.read()).status).toBe("partial");
	expect(get).toHaveBeenCalledTimes(64);
	expect((await reader.read(true)).status).toBe("ready");
	expect(get).toHaveBeenCalledTimes(65);
	objects[0].size = 32 * 1024 * 1024;
	expect((await reader.read(true)).status).toBe("partial");
	expect(get).toHaveBeenCalledTimes(65);
});

it("cannot restore a cleared cache when an in-flight sync finishes after disconnect", async () => {
	const app = appMock();
	const s = fixture();
	const reader = new LogReader(app, () => s);
	list.mockResolvedValue({ objects: [{ name: "prefix/site2026-12-20-00-00-00-a", size: 10, etag: "test" }] });
	get.mockImplementation(async () => {
		s.agentLogs = undefined;
		reader.reset(true);
		return { content: Buffer.alloc(0) };
	});
	await reader.read();
	expect(get).toHaveBeenCalledOnce();
	expect(app.loadLocalStorage("")).toBeNull();
	expect(reader.read()).toBeUndefined();
});

it("identifies each failed check without exposing SDK errors or changing existing delivery", async () => {
	const s = fixture();
	const existing = { bucket: "my-logs", prefix: "prefix/" };
	const connect = () => connectLogs(s, existing, existing.bucket);
	const secret = new Error("sensitive signed URL");
	ossRequest.mockRejectedValueOnce(secret);
	await expect(inspectLogs(getStore(s))).rejects.toMatchObject({ issue: "config", message: "logs.config" });
	acl.mockRejectedValueOnce(secret);
	await expect(connect()).rejects.toMatchObject({ issue: "acl" });
	list.mockRejectedValueOnce(secret);
	await expect(connect()).rejects.toMatchObject({ issue: "list" });
	const log = { name: "prefix/site2026-12-20-00-00-00-a", size: 60, etag: "x" };
	list.mockResolvedValue({ objects: [log, { ...log, name: "prefix/site-unrelated.txt" }] });
	get.mockRejectedValueOnce(secret);
	await expect(connect()).rejects.toMatchObject({ issue: "download", message: "logs.download" });
	expect(get).toHaveBeenCalledWith(log.name);
	get.mockResolvedValueOnce({ content: Buffer.from("not a log") });
	await expect(connect()).rejects.toMatchObject({ issue: "format" });
	log.size = 20 * 1024 * 1024;
	await expect(connect()).rejects.toMatchObject({ issue: "size" });
	await expect(connectLogs(s, existing, existing.bucket, false)).resolves.toMatchObject({ config: existing, sample: "skipped" });
	expect(get).toHaveBeenCalledTimes(2);
	expect(ossRequest.mock.calls.every(([p]) => p.method === "GET")).toBe(true);
});

it("exposes the latest read issue to settings without starting a sync, then clears it on recovery", async () => {
	const s = fixture();
	const reader = new LogReader(appMock(), () => s);
	expect(reader.latest()).toBeUndefined();
	expect(ossRequest).not.toHaveBeenCalled();
	list.mockResolvedValueOnce({ objects: [{ name: "prefix/site2026-12-20-00-00-00-a", size: 10, etag: "x" }] });
	get.mockRejectedValueOnce({ status: 403, code: "AccessDenied", message: "secret" });
	await reader.read();
	expect(await reader.latest()).toMatchObject({ issue: "download", status: "failed", diagnostic: { status: 403, code: "AccessDenied" } });
	expect(list).toHaveBeenCalledTimes(1);
	await reader.read(true);
	expect((await reader.latest()).issue).toBeUndefined();
	expect((await reader.latest()).diagnostic).toBeUndefined();
	expect((await reader.latest()).status).toBe("empty");
	s.ossBucket = "another";
	expect(reader.latest()).toBeUndefined();
});

it("keeps only diagnostic identifiers from OSS failures, including timeouts without HTTP responses", async () => {
	const source = getStore(fixture());
	const fields = { status: 403, code: "AccessDenied", requestId: "5FF16B65F05BC932307A3C3C", ecCode: "0003-00000001" };
	ossRequest.mockRejectedValueOnce(Object.assign(new Error("https://example.test/?Signature=private"), {
		...fields, params: { headers: { Authorization: "secret" } }, hostId: "private-bucket",
	}));
	const failure = await inspectLogs(source).catch((e: unknown) => e);
	expect(failure).toMatchObject({ issue: "config", diagnostic: fields });
	expect(JSON.stringify(failure)).not.toMatch(/private|secret|Signature|Authorization/);
	ossRequest.mockRejectedValueOnce({ name: "ResponseTimeoutError", status: -1, message: "secret" });
	await expect(inspectLogs(source)).rejects.toMatchObject({ diagnostic: { code: "ResponseTimeoutError" } });
	ossRequest.mockRejectedValueOnce({ code: "RequestError", message: "getaddrinfo ENOTFOUND private-bucket?Signature=secret" });
	const network = await inspectLogs(source).catch((e: unknown) => e);
	expect(network).toMatchObject({ diagnostic: { code: "ENOTFOUND" } });
	expect(JSON.stringify(network)).not.toMatch(/secret|private-bucket/);
	ossRequest.mockRejectedValueOnce({ code: "LTAI12345678", requestId: "signed?token=secret", ecCode: "secret", status: -2 });
	const invalid = await inspectLogs(source).catch((e: unknown) => e);
	expect(JSON.stringify(invalid)).not.toMatch(/LTAI|secret|status/);
});

it("distinguishes the publishing ACL from a failed write, and never retries a write automatically", async () => {
	const s = fixture();
	const denied = { status: 403, code: "AccessDenied" };
	acl.mockResolvedValueOnce({ acl: "private", owner: { id: "123" } }).mockRejectedValueOnce(denied);
	await expect(connectLogs(s, null, "my-logs")).rejects.toMatchObject({ issue: "sourceAcl", diagnostic: denied });
	expect(ossRequest).not.toHaveBeenCalled();
	ossRequest.mockResolvedValueOnce({ data: Buffer.from(empty) }).mockRejectedValueOnce(denied);
	await expect(connectLogs(s, null, "my-logs")).rejects.toMatchObject({ issue: "delivery", diagnostic: denied });
	expect(ossRequest.mock.calls.map(([p]) => p.method)).toEqual(["GET", "PUT"]);
});

it.each(["-a", ""])("verifies a sample with or without an OSS random suffix (%#)", async suffix => {
	const s = fixture();
	const steps: string[] = [];
	list.mockResolvedValue({ objects: [{ name: "prefix/site2026-12-20-00-00-00" + suffix, size: 100, etag: "x" }] });
	get.mockResolvedValue({ content: Buffer.from('1 - - [03/Jan/2021:14:59:49 +0800] "GET /notes/abc HTTP/1.0" 200 11 0 "-" "GPTBot/1.0" "site" "req" "true" "id" "GetObject" "site" "notes/abc" 11') });
	const result = await connectLogs(s, s.agentLogs, "my-logs", true, step => steps.push(step));
	expect(result.sample).toBe("verified");
	expect(steps).toEqual(["acl", "list", "config", "download"]);
});
