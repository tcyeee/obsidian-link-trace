import { createHash, createHmac } from "crypto";
import { requestUrl, type SecretStorage } from "obsidian";
import type { DailyPoint, PageSummary, AnalyticsInjectConfig } from "./analytics";

// Shared by page registration, the published tracker and all statistics reads.
// Preserve the original origin-scoped secret ID across plugin upgrades.
const ORIGIN = "https://stats.viii.me";
const SECRET_ID = "link-trace-" + createHash("sha256").update(ORIGIN).digest("hex").slice(0, 32);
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

async function api(path: string, method: string, token?: string): Promise<unknown> {
	let timer: number | undefined;
	try {
		const response = await Promise.race([
			requestUrl({
				url: ORIGIN + "/v1/" + path, method, throw: false,
				headers: token ? { Authorization: "Bearer " + token } : {},
			}),
			new Promise<never>((_, reject) => {
				timer = window.setTimeout(() => reject(new Error("Analytics timeout")), 4000);
			}),
		]);
		if (method === "PUT" && response.status === 204) {
			return Object.entries(response.headers ?? {}).some(([name, value]) =>
				name.toLowerCase() === "x-link-trace-reading" && value === "1");
		}
		if (method === "GET" && path.startsWith("stats/") && response.status === 404) return undefined;
		if (method === "PUT" || response.status !== 200) throw new Error("Analytics request failed");
		return response.json;
	} finally {
		window.clearTimeout(timer);
	}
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
	const registration = api("register", "POST").then((data) => {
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

export async function registerPage(storage: SecretStorage, link: string): Promise<AnalyticsInjectConfig> {
	const token = await enroll(storage);
	const id = pageId(token, link);
	const reading = await api("pages/" + id, "PUT", token);
	return { collectUrl: ORIGIN + "/v1/collect/" + id, reading: reading === true };
}

export type StatsDays = 7 | 14 | 30;

export interface ReadingTotals {
	activeMs: number;
	durationSamples: number;
	progressSamples: number;
	reachedEnd: number;
	oneScreen: number;
}

export interface Visit {
	device: string | null;
	region: string | null;
	activeMs: number | null;
	progress: number | null;
	oneScreen: boolean | null;
}

export interface LinkTraceDetail {
	readingSince?: string | null;
	visits?: Visit[];
	views: number;
	daily: (DailyPoint & { measured?: number } & Partial<ReadingTotals>)[];
	visitors?: Record<StatsDays, number>;
	recent: Date[];
}

function isCount(n: unknown): n is number {
	return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

/** Unregistered pages return undefined. Reserve null for actual read failures. */
export async function readDetail(storage: SecretStorage, link: string): Promise<LinkTraceDetail | undefined | null> {
	try {
		const token = credential(storage);
		if (!token) return undefined;
		const data = await api("stats/" + pageId(token, link), "GET", token) as Omit<LinkTraceDetail, "recent"> & { recent: string[] };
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
			? data.visits.slice(0, 5).map(v => ({
				activeMs: isCount(v?.activeMs) && v.activeMs <= 86400000 ? v.activeMs : null,
				progress: isCount(v?.progress) && v.progress <= 100 ? v.progress : null,
				oneScreen: v?.oneScreen === true && v.progress === 100,
				device: typeof v?.device === "string" ? v.device : null,
				region: typeof v?.region === "string" ? v.region : null,
			})) : undefined;
		return { views: data.views, daily: data.daily, recent, visitors: data.visitors, readingSince, visits };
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
		const rows = await api("stats", "GET", token);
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
