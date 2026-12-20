import { expect, it } from "vitest";
import type { LogReport } from "../analytics/log-sync";
import { mountLogStats } from "./log-stats";

const base = "https://notes.test/notes/";
const last = Date.parse("2026-12-20T12:00:00Z");
const report: LogReport = {
	base, status: "ready",
	pages: new Map([
		["a", { count: 4, last, agents: new Map([["GPTBot", { count: 4, last }]]) }],
		["b", { count: 3, last: last - 90000, agents: new Map() }],
	]),
};

async function render(mode: "overview" | "popover" | "detail", logs?: LogReport, links = [base + "a"]) {
	const text: string[] = [];
	const el = {
		isConnected: true,
		createSpan: () => el,
		createDiv: (options: { text?: string }) => {
			if (options.text) text.push(options.text);
			return el;
		},
		createEl: (_tag: string, options: { text: string }) => { text.push(options.text); return el; },
		setText: (value: string) => { text[text.length - 1] = value; },
	};
	const snapshot = logs && Promise.resolve(logs);
	mountLogStats(el as unknown as HTMLElement, snapshot, links, mode);
	await snapshot;
	return text;
}

it("hides the entire section without a connection", async () => {
	for (const mode of ["overview", "popover", "detail"] as const) {
		expect(await render(mode)).toEqual([]);
	}
});

it("shows only agent counts and last visits, with per-agent rows in details", async () => {
	const time = new Date(last).toLocaleString("zh");
	expect(await render("overview", report, [base + "a", base + "b", base + "a"])).toEqual([
		"Agent 访问 · 近 7 天", "访问 7 次 · 最后访问 " + time,
	]);
	expect(await render("popover", report)).toEqual(["Agent 访问 · 近 7 天", "访问 4 次 · 最后访问 " + time]);
	expect(await render("detail", report)).toEqual([
		"Agent 访问 · 近 7 天", "访问 4 次 · 最后访问 " + time, "GPTBot × 4", time,
	]);
});

it("distinguishes zero agent visits from missing logs", async () => {
	const pages = new Map();
	expect(await render("detail", { ...report, pages })).toContain("访问 0 次 · 最后访问 —");
	expect(await render("detail", { ...report, pages, status: "empty" })).toContain("等待云端投递日志，稍后请刷新。");
});
