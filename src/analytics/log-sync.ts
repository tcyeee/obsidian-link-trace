import type { App } from "obsidian";
import type { ShareOnlineSettings } from "../ui/settings";
import { getStore, type LogObject } from "../publish/storage";
import {
	activeLogs, inspectLogs, listLogPage, LogCheckError, logStore, logWindow, readLogFile, type LogConfig, type LogDiagnostic, type LogIssue,
} from "./log-config";
import { classifyAgent, MAX_BYTES, PAGE_NAME, type LogCount } from "./access-log";

const CACHE = "link-trace.access-logs.v1";
const BATCH = 64;
const DOWNLOAD_LIMIT = 32 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isLogCount(row: unknown): row is LogCount {
	return isRecord(row) && typeof row.page === "string" && PAGE_NAME.test(row.page)
		&& typeof row.agent === "string"
		&& typeof row.day === "number" && Number.isSafeInteger(row.day)
		&& typeof row.count === "number" && Number.isSafeInteger(row.count) && row.count > 0
		&& typeof row.last === "number" && Number.isFinite(new Date(row.last).getTime());
}

export interface PageRequests {
	count: number;
	last: number;
	agents: Map<string, { count: number; last: number }>;
}

function emptyPage(): PageRequests {
	return { count: 0, last: 0, agents: new Map() };
}

export interface LogReport {
	issue?: LogIssue;
	diagnostic?: LogDiagnostic;
	status: "ready" | "empty" | "partial" | "failed" | "changed";
	pages: Map<string, PageRequests>;
	base: string;
}

export function requestsFor(report: LogReport, link: string): PageRequests | undefined {
	try {
		const url = new URL(link);
		const address = url.origin + url.pathname;
		if (!address.startsWith(report.base)) return;
		const page = address.slice(report.base.length);
		if (!PAGE_NAME.test(page)) return;
		return report.pages.get(page) ?? (report.status === "ready" ? emptyPage() : undefined);
	} catch { return; }
}

function summarize(files: Record<string, LogCount[]>, first: number, today: number): LogReport["pages"] {
	const pages: LogReport["pages"] = new Map();
	for (const rows of Object.values(files)) {
		for (const row of rows) {
			if (row.day < first || row.day > today) continue;
			// Older caches also contain browsers and generic HTTP clients.
			if (!classifyAgent(row.agent)) continue;
			const page = pages.get(row.page) ?? emptyPage();
			page.count += row.count;
			page.last = Math.max(page.last, row.last);
			pages.set(row.page, page);
			const previous = page.agents.get(row.agent);
			page.agents.set(row.agent, {
				count: (previous?.count ?? 0) + row.count, last: Math.max(previous?.last ?? 0, row.last),
			});
		}
	}
	return pages;
}

function scope(s: ShareOnlineSettings) {
	const cfg = activeLogs(s);
	return cfg && JSON.stringify([cfg.source, cfg.bucket, cfg.prefix, s.storageProvider === "tencent"
		? [s.cosPrefix, s.cosDomain] : [s.ossPrefix, s.ossDomain]]);
}

// List the overlapping window each time so late deliveries are not lost.
// A file is immutable in normal use. Replacing its ETag replaces its contribution.
async function syncLogs(app: App, s: ShareOnlineSettings, cfg: LogConfig,
	current: () => boolean): Promise<LogReport> {
	const source = getStore(s);
	const target = logStore(s, cfg.bucket);
	const base = new URL(source.publicUrl(source.prefix + "/")).href;
	const { today, first, prefix, marker: start, matches } = logWindow(s, cfg);
	let marker = start;
	const cached: unknown = app.loadLocalStorage(CACHE);
	const id = scope(s);
	const previous = isRecord(cached) && cached.scope === id && isRecord(cached.files) ? cached.files : undefined;
	const files: Record<string, LogCount[]> = {};
	const config = await inspectLogs(source);
	if (!config || config.bucket !== cfg.bucket || config.prefix !== cfg.prefix) {
		return { status: "changed", issue: "changed", base, pages: new Map() };
	}
	const pending: { file: LogObject; key: string }[] = [];
	let incomplete = false;
	let issue: LogIssue | undefined;
	let diagnostic: LogDiagnostic | undefined;
	for (let i = 0; i < 10; i++) {
		if (!current()) throw new Error("Cancelled");
		const page = await listLogPage(target, prefix, marker);
		for (const file of page.files) {
			if (!matches(file)) continue;
			const key = JSON.stringify([file.key, file.etag, file.size]);
			// Treat a corrupt entry as a cache miss, keeping other files and download limits intact.
			const rows = previous?.[key];
			if (Array.isArray(rows) && rows.every(isLogCount)) files[key] = rows;
			else if (!Number.isFinite(file.size) || file.size > MAX_BYTES) issue = "size";
			else pending.push({ file, key });
		}
		if (!page.next) break;
		if (page.next === marker || i === 9) { incomplete = true; break; }
		marker = page.next;
	}
	let attempted = 0;
	let downloaded = 0;
	let downloadErrors = 0;
	for (const { file, key } of pending.reverse()) {
		if (!current()) throw new Error("Cancelled");
		if (attempted++ >= BATCH || downloaded + file.size > DOWNLOAD_LIMIT || downloadErrors >= 3) {
			incomplete = true;
			break;
		}
		downloaded += file.size;
		try {
			files[key] = await readLogFile(target, file, s, source.prefix);
			downloadErrors = 0;
		} catch (error) {
			issue = error instanceof LogCheckError ? error.issue : "download";
			diagnostic = error instanceof LogCheckError ? error.diagnostic : undefined;
			if (issue === "download") downloadErrors++;
		}
	}
	if (!current()) throw new Error("Cancelled");
	const pages = summarize(files, first, today);
	const any = Object.keys(files).length > 0;
	try { app.saveLocalStorage(CACHE, { scope: id, files }); } catch { incomplete = true; }
	return { base, pages, issue, diagnostic, status: incomplete || issue ? (any ? "partial" : "failed") : any ? "ready" : "empty" };
}

// One shared snapshot per vault. Opening a popover during a refresh reuses the same downloads.
export class LogReader {
	private last?: { id: string; started: number; result: Promise<LogReport>; busy: boolean };
	private generation = 0;

	constructor(private app: App, private settings: () => ShareOnlineSettings) {}

	reset(clear = false) {
		this.generation++;
		this.last = undefined;
		if (clear) this.app.saveLocalStorage(CACHE, null);
	}

	// Rendering settings only observes an existing sync. It must not start a download.
	latest(): Promise<LogReport> | undefined {
		return this.last?.id === scope(this.settings()) ? this.last?.result : undefined;
	}

	read(force = false): Promise<LogReport> | undefined {
		const s = { ...this.settings() };
		const cfg = activeLogs(s);
		if (!cfg) return;
		const id = scope(s);
		if (this.last && this.last.id === id && (this.last.busy || (!force && Date.now() - this.last.started < 60000))) {
			return this.last.result;
		}
		const generation = ++this.generation;
		const current = () => this.generation === generation && scope(this.settings()) === id;
		const result = syncLogs(this.app, s, cfg, current)
			.catch((error: unknown): LogReport => ({
				status: "failed", base: "", pages: new Map(),
				issue: error instanceof LogCheckError ? error.issue : "settings",
				diagnostic: error instanceof LogCheckError ? error.diagnostic : undefined,
			}))
			.finally(() => { if (this.last?.result === result) this.last.busy = false; });
		this.last = { id, started: Date.now(), result, busy: true };
		return result;
	}
}
