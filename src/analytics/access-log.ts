import { gunzipSync } from "zlib";

const agents = [
	"ChatGPT-User", "Claude-User", "Perplexity-User", "MistralAI-User",
	"OAI-SearchBot", "Claude-SearchBot", "PerplexityBot", "GPTBot", "ClaudeBot",
	"Applebot", "Bytespider", "Googlebot", "bingbot", "DuckDuckBot",
	"curl", "Wget", "python-requests", "python-httpx", "Go-http-client", "node-fetch",
	"axios", "HeadlessChrome",
];
const agentPattern = new RegExp("\\b(" + agents.join("|") + ")\\b", "i");

export function classifyAgent(ua: string): string {
	const match = agentPattern.exec(ua)?.[1].toLowerCase();
	return agents.find(name => name.toLowerCase() === match) ?? "";
}

export interface LogCount {
	page: string;
	agent: string; // Empty for ordinary browsers and unknown clients.
	day: number;
	count: number;
	last: number;
}

interface RequestRow {
	bucket: string;
	path: string;
	at: number;
	ua: string;
}

function decode(value: string): string {
	try { return decodeURIComponent(value); } catch { return value; }
}

// OSS stores a quoted HTTP request, referrer and UA in a space-delimited record.
// https://help.aliyun.com/zh/oss/user-guide/logging
function ossRow(line: string): RequestRow | null | undefined {
	const f = line.match(/"(?:[^"\\]|\\.)*"|\[[^\]]*\]|\S+/g);
	if (!f || f.length < 17 || !f[3].startsWith("[")) return undefined;
	if (!f[4].startsWith('"GET ') || f[5] !== "200" || f[14] !== '"GetObject"') return null;
	const date = f[3].slice(1, -1).replace(/^(\d+)\/(\w+)\/(\d+):/, "$1 $2 $3 ");
	return { at: Date.parse(date), bucket: f[15].slice(1, -1), path: f[16].slice(1, -1), ua: f[9].slice(1, -1) };
}

// COS delivery files use tabs (including a separate deltaDataSize field).
// https://cloud.tencent.com/document/product/436/37414
function cosRow(line: string): RequestRow | null | undefined {
	const f = line.split("\t");
	if (f.length < 15) return undefined;
	if (f[12].toLowerCase() !== "get" || !/^200(?:\s|$)/.test(f[14]) || f[5].toLowerCase() !== "getobject") return null;
	return { at: Date.parse(f[3]), bucket: f[1], path: f[11].split("?")[0], ua: f[13] };
}

export const PAGE_NAME = /^[a-z0-9]+(?:\.html|\/index\.html)?$/i;
export const DAY = 86_400_000;
export const MAX_BYTES = 16 * 1024 * 1024;

export function parseLog(data: Buffer, cos: boolean, bucket: string, prefix: string): LogCount[] {
	if (data.length > MAX_BYTES) throw new Error("logs.size");
	const bytes = data[0] === 0x1f && data[1] === 0x8b
		? gunzipSync(data, { maxOutputLength: MAX_BYTES }) : data;
	const counts = new Map<string, LogCount>();
	let recognized = false;
	for (const line of bytes.toString("utf8").split(/\r?\n/)) {
		if (!line || line.length > 65536) continue;
		const row = cos ? cosRow(line) : ossRow(line);
		if (row === undefined) continue;
		if (!row) { recognized = true; continue; }
		if (!Number.isFinite(row.at)) continue;
		recognized = true;
		if (row.bucket !== bucket) continue;
		const path = decode(row.path).replace(/^\//, "");
		if (!path.startsWith(prefix + "/")) continue;
		const page = path.slice(prefix.length + 1);
		if (!PAGE_NAME.test(page)) continue;
		const agent = classifyAgent(decode(row.ua));
		const day = Math.floor(row.at / DAY);
		const id = JSON.stringify([page, agent, day]);
		const count = counts.get(id) ?? { page, agent, day, count: 0, last: 0 };
		count.count++;
		count.last = Math.max(count.last, row.at);
		counts.set(id, count);
	}
	if (!recognized && bytes.length) throw new Error("logs.format");
	return [...counts.values()];
}
