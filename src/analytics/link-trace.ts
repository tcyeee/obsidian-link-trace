import { createHash, createHmac } from "crypto";
import { requestUrl, type RequestUrlResponse, type SecretStorage } from "obsidian";
import type { DailyPoint, PageSummary, AnalyticsInjectConfig } from "./analytics";

// Only these two origins share a database. Self-hosted builds must never send
// their vault credentials to the built-in fallback.
const ORIGIN: string = "https://stats.viii.me";
const FALLBACK = ORIGIN === "https://stats.viii.me" ? "https://stats.tcyeee.top" : undefined;
const SECRET_ID = "link-trace-" + createHash("sha256").update(ORIGIN).digest("hex").slice(0, 32);
const retryPrimaryAt = new WeakMap<SecretStorage, number>();
const RETRY_AFTER_MS = 5 * 60_000;
const HEX = /^[a-f0-9]{64}$/;
const pending = new WeakMap<SecretStorage, Promise<string>>();

// No URL, title, vault name or storage credentials are sent to the service.
// Bind the ID to the full public location so identical paths on different hosts
// (or different vaults) never share a counter.
export function pageId(token: string, link: string): string {
	const url = new URL(link);
	if (!["https:", "http:"].includes(url.protocol)) throw new Error("Invalid share URL");
	return createHmac("sha256", token).update(url.origin + url.pathname).digest("hex");
}

async function requestAt(origin: string, path: string, method: string, token?: string) {
	let timer: number | undefined;
	try {
		const response = await Promise.race([
			requestUrl({
				url: origin + "/v1/" + path, method, throw: false,
				headers: token ? { Authorization: "Bearer " + token } : {},
			}),
			new Promise<never>((_, reject) => {
				timer = window.setTimeout(() => reject(new Error("Analytics timeout")), FALLBACK ? 2000 : 4000);
			}),
		]);
		// A domain block page can arrive as HTML with a successful status.
		const html = response.status < 400 && Object.entries(response.headers ?? {}).some(([name, value]) =>
			name.toLowerCase() === "content-type" && /^text\/html/i.test(value));
		if (html || response.status === 0 || response.status >= 500 || response.status === 408) {
			throw new Error("Analytics unavailable");
		}
		return response;
	} finally {
		window.clearTimeout(timer);
	}
}

async function api(storage: SecretStorage, path: string, method: string, token?: string): Promise<unknown> {
	const onBackup = FALLBACK && (retryPrimaryAt.get(storage) ?? 0) > Date.now();
	const first = onBackup ? FALLBACK : ORIGIN;
	const second = onBackup ? ORIGIN : FALLBACK;
	let response: RequestUrlResponse;
	try {
		response = await requestAt(first, path, method, token);
	} catch (error) {
		if (!second) throw error;
		response = await requestAt(second, path, method, token);
		if (onBackup) retryPrimaryAt.delete(storage);
		else retryPrimaryAt.set(storage, Date.now() + RETRY_AFTER_MS);
	}
	// Both hosts enforce the same permissions, quotas and page registrations.
	if (method === "PUT" && response.status === 204) {
		const supports = (key: string) => Object.entries(response.headers ?? {}).some(([name, value]) =>
			name.toLowerCase() === key && value === "1");
		return { reading: supports("x-link-trace-reading"), details: supports("x-link-trace-details") };
	}
	if (method === "GET" && path.startsWith("stats/") && response.status === 404) return undefined;
	if (method === "PUT" || response.status !== 200) throw new Error("Analytics request failed");
	return response.json;
}

function credential(storage: SecretStorage): string | null {
	const token = storage.getSecret(SECRET_ID);
	if (token && !HEX.test(token)) throw new Error("Invalid credential");
	return token;
}

// Coalesce concurrent first publishes without sharing identity between vaults.
async function enroll(storage: SecretStorage): Promise<string> {
	const existing = credential(storage);
	if (existing) return existing;
	const active = pending.get(storage);
	if (active !== undefined) return active;
	const registration = api(storage, "register", "POST").then((data) => {
		const token = (data as { token?: unknown })?.token;
		if (typeof token !== "string" || !HEX.test(token)) throw new Error("Invalid registration");
		storage.setSecret(SECRET_ID, token);
		return token;
	});
	pending.set(storage, registration);
	try {
		return await registration;
	} finally {
		pending.delete(storage);
	}
}

export async function registerPage(storage: SecretStorage, link: string, details = false): Promise<AnalyticsInjectConfig> {
	const token = await enroll(storage);
	const id = pageId(token, link);
	const support = await api(storage, "pages/" + id + (details ? "?details=true" : ""), "PUT", token) as {
		reading: boolean; details: boolean;
	};
	const path = "/v1/collect/" + id;
	return {
		collectUrl: ORIGIN + path, fallbackUrl: FALLBACK && FALLBACK + path, reading: support.reading,
		details: details && support.reading && support.details,
	};
}

export type StatsDays = 7 | 14 | 30 | 90;

export interface ReadingTotals {
	activeMs: number;
	durationSamples: number;
	progressSamples: number;
	reachedEnd: number;
	oneScreen: number;
}

export interface Visit {
	/** Page-scoped browser identifier, only available for opted-in detailed visits. */
	visitorKey?: string;
	device: string | null;
	region: string | null;
	ip?: string | null;
	activeMs: number | null;
	progress: number | null;
	oneScreen: boolean | null;
}

export interface LinkTraceDetail {
	readingSince?: string | null;
	visits?: Visit[];
	views: number;
	daily: (DailyPoint & { measured?: number } & Partial<ReadingTotals>)[];
	visitors?: Partial<Record<StatsDays, number>>;
	olderBefore?: number;
	recent: Date[];
}

function isCount(n: unknown): n is number {
	return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

function parseVisit(v: Visit): Visit {
	return {
		visitorKey: typeof v?.visitorKey === "string" && HEX.test(v.visitorKey) ? v.visitorKey : undefined,
		activeMs: isCount(v?.activeMs) && v.activeMs <= 86400000 ? v.activeMs : null,
		progress: isCount(v?.progress) && v.progress <= 100 ? v.progress : null,
		oneScreen: v?.oneScreen === true && v.progress === 100,
		device: typeof v?.device === "string" ? v.device : null,
		region: typeof v?.region === "string" ? v.region : null,
		ip: typeof v?.ip === "string" && /^[a-fA-F0-9:.]{2,45}$/.test(v.ip) ? v.ip : null,
	};
}

export async function readOlderVisits(storage: SecretStorage, link: string, before: number) {
	const token = credential(storage);
	if (!token || !isCount(before) || !before) throw new Error("Invalid visit cursor");
	const path = "stats/" + pageId(token, link) + "/visits?before=" + before;
	const data = await api(storage, path, "GET", token) as {
		entries: (Visit & { openedAt: string; viewNo: number })[];
		olderBefore: number | null;
	};
	if (!Array.isArray(data?.entries) || data.entries.length > 25) throw new Error("Invalid visits");
	let cursor = before;
	const entries = data.entries.map(row => {
		const date = new Date(row?.openedAt);
		if (typeof row?.openedAt !== "string" || !Number.isFinite(date.getTime()) ||
			!isCount(row.viewNo) || !row.viewNo || row.viewNo >= cursor) throw new Error("Invalid visit");
		cursor = row.viewNo;
		return { date, visit: parseVisit(row) };
	});
	if (data.olderBefore != null && (cursor === before || data.olderBefore !== cursor)) throw new Error("Invalid cursor");
	return { entries, olderBefore: data.olderBefore };
}

/** Unregistered pages return undefined. Reserve null for actual read failures. */
export async function readDetail(storage: SecretStorage, link: string): Promise<LinkTraceDetail | undefined | null> {
	try {
		const token = credential(storage);
		if (!token) return undefined;
		const data = await api(storage, "stats/" + pageId(token, link), "GET", token) as Omit<LinkTraceDetail, "recent"> & { recent: string[] };
		if (data === undefined) return undefined;
		if (!isCount(data.views) || !Array.isArray(data.daily) || !Array.isArray(data.recent) ||
			!data.daily.every(p => typeof p.day === "string" && isCount(p.count))) return null;
		if (!data.recent.every(t => typeof t === "string")) return null;
		const recent = data.recent.slice(0, 5).map(t => new Date(t));
		if (recent.some(t => !Number.isFinite(t.getTime()))) return null;
		const readingSince = data.readingSince === null || (typeof data.readingSince === "string"
			&& /^\d{4}-\d{2}-\d{2}$/.test(data.readingSince)) ? data.readingSince : undefined;
		// Never shift samples onto other timestamps if the two arrays don't match.
		const visits = Array.isArray(data.visits) && data.visits.length === data.recent.length
			? data.visits.slice(0, 5).map(parseVisit) : undefined;
		const olderBefore = visits && isCount(data.olderBefore) && data.olderBefore > 0 ? data.olderBefore : undefined;
		return { views: data.views, daily: data.daily, recent, visitors: data.visitors, readingSince, visits, olderBefore };
	} catch {
		return null;
	}
}

function isSummaryRow(row: unknown): row is { id: string; views: number; lastVisit?: unknown } {
	return typeof row === "object" && row !== null &&
		"id" in row && typeof row.id === "string" && HEX.test(row.id) &&
		"views" in row && isCount(row.views);
}

export async function readSummaries(storage: SecretStorage, links: string[]): Promise<Map<string, PageSummary> | null> {
	try {
		const token = credential(storage);
		if (!token) return new Map();
		const rows = await api(storage, "stats", "GET", token);
		if (!Array.isArray(rows)) return null;
		const counts = new Map<string, PageSummary>();
		for (const row of rows) {
			if (!isSummaryRow(row)) return null;
			const summary: PageSummary = { views: row.views };
			if (row.lastVisit === null) summary.lastVisit = null;
			else if (typeof row.lastVisit === "string" && Number.isFinite(Date.parse(row.lastVisit))) {
				summary.lastVisit = new Date(row.lastVisit);
			}
			counts.set(row.id, summary);
		}
		const result = new Map<string, PageSummary>();
		for (const link of links) {
			if (!/^https?:\/\//i.test(link)) continue;
			const summary = counts.get(pageId(token, link));
			if (summary) result.set(link, summary);
		}
		return result;
	} catch {
		return null;
	}
}
