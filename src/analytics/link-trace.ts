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
	let timer: ReturnType<typeof setTimeout>;
	try {
		const response = await Promise.race([
			requestUrl({
				url: ORIGIN + "/v1/" + path, method, throw: false,
				headers: token ? { Authorization: "Bearer " + token } : {},
			}),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error("Analytics timeout")), 4000);
			}),
		]);
		if (method === "PUT" && response.status === 204) return;
		if (method === "PUT" || response.status !== 200) throw new Error("Analytics request failed");
		return response.json;
	} finally {
		clearTimeout(timer);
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
	if (active) return active;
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
	await api("pages/" + id, "PUT", token);
	return { collectUrl: ORIGIN + "/v1/collect/" + id };
}

export type StatsDays = 7 | 14 | 30;

export interface LinkTraceDetail {
	views: number;
	daily: (DailyPoint & { measured?: number })[];
	visitors?: Record<StatsDays, number>;
	recent: Date[];
}

function isCount(n: unknown): n is number {
	return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

export async function readDetail(storage: SecretStorage, link: string): Promise<LinkTraceDetail | null> {
	try {
		const token = credential(storage);
		if (!token) return null;
		const data = await api("stats/" + pageId(token, link), "GET", token) as Omit<LinkTraceDetail, "recent"> & { recent: string[] };
		if (!isCount(data.views) || !Array.isArray(data.daily) || !Array.isArray(data.recent) ||
			!data.daily.every(p => typeof p.day === "string" && isCount(p.count))) return null;
		if (!data.recent.every(t => typeof t === "string")) return null;
		const recent = data.recent.slice(0, 5).map(t => new Date(t));
		if (recent.some(t => !Number.isFinite(t.getTime()))) return null;
		return { views: data.views, daily: data.daily, recent, visitors: data.visitors };
	} catch {
		return null;
	}
}

export async function readSummaries(storage: SecretStorage, links: string[]): Promise<Map<string, PageSummary> | null> {
	try {
		const token = credential(storage);
		if (!token) return null;
		const rows = await api("stats", "GET", token);
		if (!Array.isArray(rows)) return null;
		const counts = new Map<string, PageSummary>();
		for (const row of rows) {
			if (typeof row.id !== "string" || !HEX.test(row.id) || !isCount(row.views)) return null;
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
