import type { ShareOnlineSettings } from "../ui/settings";
import { getStore, type LogObject, type LogStore } from "../publish/storage";
import { decodeXml } from "../publish/stores/tencent-store";
import { DAY, MAX_BYTES, parseLog } from "./access-log";

export type LogStep = "config" | "sourceAcl" | "acl" | "list" | "download" | "delivery";
export type LogIssue = LogStep | "settings" | "response" | "target" | "sameBucket" | "private" | "owner" | "format" | "size" | "changed";

export interface LogDiagnostic {
	status?: number;
	code?: string;
	requestId?: string;
	ecCode?: string;
}

// SDK messages, params, headers and response bodies can contain credentials and signed URLs.
// Only keep bounded identifiers. ali-oss reports some transport failures by name alone.
function diagnostic(error: unknown): LogDiagnostic {
	if (!error || typeof error !== "object") return {};
	const { status, code, name, requestId, ecCode, message } = error as Record<string, unknown>;
	const result: LogDiagnostic = {};
	if (typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599) result.status = status;
	if (typeof code === "string" && /^(?!LTAI|STS)[A-Za-z][A-Za-z0-9_]{1,63}$/.test(code)) result.code = code;
	else if (typeof name === "string" && /^(ResponseTimeout|ConnectionTimeout|RequestTimeout|Timeout|Network)Error$/.test(name)) result.code = name;
	// urllib can replace errno with RequestError and keep the original errno only in the message.
	if (typeof message === "string" && (!result.code || result.code === "RequestError" || result.code === "ResponseError")) {
		const errno = message.match(/\b(ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|CERT_HAS_EXPIRED)\b/)?.[1];
		if (errno) result.code = errno;
	}
	if (typeof requestId === "string" && /^[a-fA-F0-9-]{8,64}$/.test(requestId)) result.requestId = requestId;
	if (typeof ecCode === "string" && /^\d{4}-[\dA-Fa-f]{8}$/.test(ecCode)) result.ecCode = ecCode;
	return result;
}

// Do not pass SDK errors to the UI. They can include request URLs and signed headers.
export class LogCheckError extends Error {
	constructor(readonly issue: LogIssue, readonly diagnostic?: LogDiagnostic) {
		super("logs." + issue);
	}
}

async function check<T>(issue: LogStep, action: () => Promise<T>): Promise<T> {
	try { return await action(); }
	catch (error) { throw new LogCheckError(issue, diagnostic(error)); }
}

export interface LogTarget {
	bucket: string;
	prefix: string;
}

export interface LogConfig extends LogTarget {
	source: string;
}

export function sourceBucket(s: ShareOnlineSettings): string {
	return s.storageProvider === "tencent" ? s.cosBucket : s.ossBucket;
}

export function logSource(s: ShareOnlineSettings): string {
	const region = s.storageProvider === "tencent" ? s.cosRegion : s.ossRegion;
	return [s.storageProvider, region, sourceBucket(s)].join("/");
}

export function activeLogs(s: ShareOnlineSettings): LogConfig | undefined {
	return s.analyticsProvider === "link-trace" && s.storageProvider !== "none"
		&& s.agentLogs?.source === logSource(s) ? s.agentLogs : undefined;
}

export function validateLogBucket(s: ShareOnlineSettings, bucket: string) {
	if (bucket && bucket === sourceBucket(s)) throw new LogCheckError("sameBucket");
	if (!/^[a-z0-9][a-z0-9-]{1,80}[a-z0-9]$/.test(bucket)
		|| (s.storageProvider === "aliyun" && bucket.length > 63)) {
		throw new LogCheckError("target");
	}
}

export function logStore(s: ShareOnlineSettings, bucket: string) {
	validateLogBucket(s, bucket);
	return getStore({ ...s, ossBucket: bucket, cosBucket: bucket });
}

// Only a positively identified empty response permits a new configuration.
// A permission error, an unexpected XML shape or an unreadable target must never enable PUT.
export async function inspectLogs(source: LogStore): Promise<LogTarget | null> {
	const xml = (await check("config", () => source.loggingXml())).trim().replace(/^<\?xml[^>]*>\s*/, "");
	const root = xml.match(/^<BucketLoggingStatus(?:\s+xmlns="[^"]*")?\s*(?:\/>|>([\s\S]*)<\/BucketLoggingStatus>)$/);
	if (!root) throw new LogCheckError("response");
	const body = root[1]?.trim() ?? "";
	// OSS also returns an empty LoggingEnabled element for a bucket without a rule.
	// Match the entire body so an incomplete rule or an unknown sibling can never authorize a PUT.
	if (!body || /^<LoggingEnabled\s*(?:\/>|>\s*<\/LoggingEnabled>)$/.test(body)) return null;
	const enabled = body.match(/^<LoggingEnabled>([\s\S]*?)<\/LoggingEnabled>$/)?.[1];
	const bucket = enabled?.match(/<TargetBucket>([^<]+)<\/TargetBucket>/)?.[1];
	if (!bucket) throw new LogCheckError("response");
	const prefix = decodeXml(enabled.match(/<TargetPrefix>([^<]*)<\/TargetPrefix>/)?.[1] ?? "");
	return { bucket, prefix };
}

// Probe the same log objects as the stats view, even if the destination also holds other data.
export function logWindow(s: ShareOnlineSettings, target: LogTarget) {
	const cos = s.storageProvider === "tencent";
	const today = Math.floor(Date.now() / DAY);
	const first = today - 6;
	const prefix = target.prefix + (cos ? "" : sourceBucket(s));
	const start = new Date((first - 1) * DAY).toISOString().slice(0, 10);
	const marker = prefix + (cos ? start.replace(/-/g, "/") : start);
	// OSS may disable the random suffix (TargetSuffix.UseRandomPart).
	const pattern = cos ? /^\d{4}\/\d\d\/\d\d\/[^/]+\.gz$/ : /^\d{4}(?:-\d\d){5}(?:-[^/]+)?$/;
	const matches = (file: LogObject) => file.key.startsWith(prefix) && pattern.test(file.key.slice(prefix.length));
	return { today, first, prefix, marker, matches };
}

export function listLogPage(store: LogStore, prefix: string, marker: string) {
	return check("list", () => store.listLogs(prefix, marker));
}

export async function readLogFile(store: LogStore, file: LogObject, s: ShareOnlineSettings, pagePrefix: string) {
	if (!Number.isFinite(file.size) || file.size > MAX_BYTES) throw new LogCheckError("size");
	const data = await check("download", () => store.readLog(file.key));
	try {
		return parseLog(data, s.storageProvider === "tencent", sourceBucket(s), pagePrefix);
	} catch (e) {
		const tooLarge = e instanceof Error && (e.message === "logs.size" || ("code" in e && e.code === "ERR_BUFFER_TOO_LARGE"));
		throw new LogCheckError(tooLarge ? "size" : "format");
	}
}

export async function connectLogs(s: ShareOnlineSettings, existing: LogTarget | null, bucket: string,
	probe = true, progress?: (step: LogStep) => void): Promise<{ config: LogConfig; sample: "verified" | "waiting" | "skipped" }> {
	const source = getStore(s);
	const target = logStore(s, bucket);
	const prefix = existing?.prefix ?? `link-trace/${sourceBucket(s)}/`;
	progress?.("acl");
	const access = await check("acl", () => target.bucketAccess());
	if (!access.private || !access.owner) throw new LogCheckError("private");
	if (!existing) {
		progress?.("sourceAcl");
		if ((await check("sourceAcl", () => source.bucketAccess())).owner !== access.owner) throw new LogCheckError("owner");
	}
	const location = logWindow(s, { bucket, prefix });
	progress?.("list");
	const page = await listLogPage(target, location.prefix, location.marker);
	progress?.("config");
	const current = await inspectLogs(source);
	if (current?.bucket !== existing?.bucket || current?.prefix !== existing?.prefix || (existing && bucket !== existing.bucket)) {
		throw new LogCheckError("changed");
	}
	const sample = existing && probe && page.files.slice().reverse().find(location.matches);
	if (sample) {
		progress?.("download");
		await readLogFile(target, sample, s, source.prefix);
	}
	if (!existing) {
		if (!/^[a-z0-9-]+$/.test(sourceBucket(s))) throw new LogCheckError("settings");
		// Only create a new rule with the default OSS service role. Never rewrite an existing role.
		const role = s.storageProvider === "aliyun" ? "<LoggingRole>AliyunOSSLoggingDefaultRole</LoggingRole>" : "";
		progress?.("delivery");
		await check("delivery", () => source.loggingXml("<BucketLoggingStatus><LoggingEnabled>" +
			`<TargetBucket>${bucket}</TargetBucket><TargetPrefix>${prefix}</TargetPrefix>${role}` +
			"</LoggingEnabled></BucketLoggingStatus>"));
	}
	return { config: { source: logSource(s), bucket, prefix }, sample: sample ? "verified" : probe ? "waiting" : "skipped" };
}
