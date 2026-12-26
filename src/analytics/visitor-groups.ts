import type { LinkTraceDetail, Visit, readOlderVisits } from "./link-trace";

export interface VisitEntry {
	date: Date;
	visit?: Visit;
}

export interface VisitorGroup {
	key: string;
	inferred: boolean;
	entries: VisitEntry[];
}

export type LoadHistory = (before: number) => ReturnType<typeof readOlderVisits>;

export function visitorKey(visit?: Visit): string | undefined {
	if (visit?.visitorKey) return visit.visitorKey;
	if (visit?.ip && ["phone", "tablet", "desktop"].includes(visit.device)) {
		return visit.ip + "/" + visit.device;
	}
}

/** Input is newest first. Missing identifiers must never form a shared "unknown" visitor. */
export function groupVisits(entries: VisitEntry[]): VisitorGroup[] {
	const groups = new Map<string, VisitorGroup>();
	for (const entry of entries) {
		const key = visitorKey(entry.visit);
		if (!key) continue;
		if (!groups.has(key)) groups.set(key, { key, inferred: !entry.visit.visitorKey, entries: [] });
		groups.get(key).entries.push(entry);
	}
	return [...groups.values()];
}

/** Keep the server's UTC day and the history cursor tied to the same snapshot. */
export class VisitHistory {
	private entries: VisitEntry[];
	private before?: number;
	private end: number;

	constructor(data: LinkTraceDetail) {
		this.entries = data.recent.map((date, i) => ({ date, visit: data.visits?.[i] }));
		this.before = data.olderBefore;
		this.end = Date.parse(data.daily[data.daily.length - 1]?.day) + 86400000;
	}

	window(days: number) {
		const start = this.end - days * 86400000;
		return this.entries.filter(e => e.date.getTime() >= start && e.date.getTime() < this.end);
	}

	hasMore(days: number): boolean {
		const oldest = this.entries[this.entries.length - 1];
		return !!this.before && !!oldest && oldest.date.getTime() >= this.end - days * 86400000;
	}

	async next(load: LoadHistory) {
		const page = await load(this.before);
		this.entries.push(...page.entries);
		this.before = page.olderBefore;
	}
}
