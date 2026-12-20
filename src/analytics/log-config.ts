import type { ShareOnlineSettings } from "../ui/settings";
import { getStore, type LogObject, type LogStore } from "../publish/storage";
import { decodeXml } from "../publish/stores/tencent-store";
import { DAY, MAX_BYTES, parseLog } from "./access-log";

export type LogIssue = "config" | "private" | "acl" | "list" | "download" | "format" | "size" | "delivery" | "changed";

// Do not pass SDK errors to the UI. They can include request URLs and signed headers.
export class LogCheckError extends Error {
	constructor(readonly issue: LogIssue) {
		super("logs." + issue);
	}
}

async function check<T>(issue: LogIssue, action: () => Promise<T>): Promise<T> {
	try { return await action(); }
	catch { throw new LogCheckError(issue); }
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
	return s.storageProvider !== "none" && s.agentLogs?.source === logSource(s) ? s.agentLogs : undefined;
}

export function logStore(s: ShareOnlineSettings, bucket: string) {
	if (!/^[a-z0-9][a-z0-9-]{1,80}[a-z0-9]$/.test(bucket) || bucket === sourceBucket(s)) {
		throw new LogCheckError("private");
	}
	return getStore({ ...s, ossBucket: bucket, cosBucket: bucket });
}

// Only a positively identified empty response permits a new configuration.
// A permission error, an unexpected XML shape or an unreadable target must never enable PUT.
export async function inspectLogs(source: LogStore): Promise<LogTarget | null> {
	const xml = (await check("config", () => source.loggingXml())).trim().replace(/^<\?xml[^>]*>\s*/, "");
	if (/^<BucketLoggingStatus(?:\s+xmlns="[^"]*")?\s*(?:\/>|>\s*<\/BucketLoggingStatus>)$/.test(xml)) return null;
	const enabled = xml.match(/<LoggingEnabled>([\s\S]*?)<\/LoggingEnabled>/)?.[1];
	const bucket = enabled?.match(/<TargetBucket>([^<]+)<\/TargetBucket>/)?.[1];
	if (!bucket) throw new LogCheckError("config");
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
	const pattern = cos ? /^\d{4}\/\d\d\/\d\d\/[^/]+\.gz$/ : /^\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d-[^/]+$/;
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
	probe = true): Promise<LogConfig> {
	const source = getStore(s);
	const target = logStore(s, bucket);
	const prefix = existing?.prefix ?? `link-trace/${sourceBucket(s)}/`;
	const access = await check("acl", () => target.bucketAccess());
	if (!access.private || !access.owner) throw new LogCheckError("private");
	if (!existing && (await check("acl", () => source.bucketAccess())).owner !== access.owner) throw new LogCheckError("private");
	const location = logWindow(s, { bucket, prefix });
	const page = await listLogPage(target, location.prefix, location.marker);
	const current = await inspectLogs(source);
	if (current?.bucket !== existing?.bucket || current?.prefix !== existing?.prefix || (existing && bucket !== existing.bucket)) {
		throw new LogCheckError("changed");
	}
	if (existing && probe) {
		const sample = page.files.slice().reverse().find(location.matches);
		if (sample) await readLogFile(target, sample, s, source.prefix);
	}
	if (!existing) {
		if (!/^[a-z0-9-]+$/.test(sourceBucket(s))) throw new LogCheckError("config");
		await check("delivery", () => source.loggingXml("<BucketLoggingStatus><LoggingEnabled>" +
			`<TargetBucket>${bucket}</TargetBucket><TargetPrefix>${prefix}</TargetPrefix>` +
			"</LoggingEnabled></BucketLoggingStatus>"));
	}
	return { source: logSource(s), bucket, prefix };
}
