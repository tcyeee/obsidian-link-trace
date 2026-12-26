// 纯函数模块：禁止 import obsidian，保证可被 vitest 直接单测。
import { trackReading } from "./reading-tracker";
import type { ShareOnlineSettings } from "../ui/settings";

export interface AnalyticsInjectConfig {
	collectUrl: string;
	fallbackUrl?: string;
	reading?: boolean;
	details?: boolean;
}

// Embedded in the page. Retry the same visit/sequence and keep subsequent
// reading updates on the working host until this page is closed.
function trackerPost(primary: string, backup?: string) {
	let current = primary;
	return async (url: string, body: string) => {
		const send = (collect: string, signal?: AbortSignal) =>
			fetch(url === primary ? collect : collect.replace("/collect/", "/reading/"), {
				method: "POST", body, mode: "no-cors", credentials: "omit", referrerPolicy: "no-referrer",
				keepalive: true, signal,
			});
		if (!backup) return send(primary);
		const first = current;
		try {
			const signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout
				? AbortSignal.timeout(2000) : undefined;
			return await send(first, signal);
		} catch {
			const second = first === primary ? backup : primary;
			const result = await send(second);
			current = second;
			return result;
		}
	};
}

export function getAnalyticsScriptTag(config: AnalyticsInjectConfig): string {
	const url = escapeAttr(config.collectUrl);
	const fallback = config.fallbackUrl ? ` data-fallback="${escapeAttr(config.fallbackUrl)}"` : "";
	// Servers without the capability header still receive their original PV/UV format.
	const reading = config.reading ? `if(typeof crypto!=="undefined"&&crypto.getRandomValues){
 (${trackReading.toString()})(url,body,randomId,post,${config.details === true});
 return;
}` : "";
	return `<script data-collect="${url}"${fallback}>(()=>{
if(!/^https?:$/.test(location.protocol))return;
const url=document.currentScript.dataset.collect;
const randomId=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");
let body="";
try{
 const key="link-trace:"+url,now=Date.now(),ttl=90*86400000;
 const [id,expires]=(localStorage.getItem(key)||"").split(":");
 if(/^[0-9a-f]{32}$/.test(id)&&+expires>now&&+expires<=now+ttl)body=id;
 else{
  const next=randomId();
  localStorage.setItem(key,next+":"+(now+ttl));
  body=next;
 }
}catch{}
const post=(${trackerPost.toString()})(url,document.currentScript.dataset.fallback);
${reading}
post(url,body).catch(()=>{});
})();</script>`;
}

/** 转义 HTML 属性值（双引号上下文）中的 & 与 " ；不处理 < >，故勿用于文本节点。 */
function escapeAttr(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/** 从 share_link 完整 URL 提取 pathname（如 /notes/ab3）；非法返回 null。 */
export function extractPathname(shareLink: string): string | null {
	try {
		return new URL(shareLink).pathname;
	} catch {
		return null;
	}
}

/** 每日访问序列中的一个点。 */
export interface DailyPoint {
	/** 日期，形如 "2026-06-01"。 */
	day: string;
	/** 当日浏览量。 */
	count: number;
}

/** 一条已发布分享页（由本库 frontmatter 扫描得到）。 */
export interface PublishedPage {
	/** 分享链接中用于显示的路径。 */
	path: string;
	/** 笔记标题（basename）。 */
	title: string;
	/** 完整分享链接 URL。 */
	shareLink: string;
	/** 发布时间（毫秒时间戳）；缺失或非法为 null。 */
	publishedAt: number | null;
	/** 笔记在库内的路径，用于点击打开。 */
	filePath: string;
}

/** 内置服务批量返回的单页统计。 */
export interface PageSummary {
	views: number;
	/** Missing on pre-upgrade servers, null when no timestamp is retained. */
	lastVisit?: Date | null;
}

export interface StatsRow extends PublishedPage, PageSummary {
	untracked?: boolean;
}

/** 只按完整链接匹配。未注册的页面不能计作零访问。 */
export function buildStatsRows(
	pages: PublishedPage[],
	summaries: ReadonlyMap<string, PageSummary>,
): StatsRow[] {
	return pages
		.map((p) => {
			const summary = summaries.get(p.shareLink);
			return { ...p, views: summary?.views ?? 0, lastVisit: summary?.lastVisit, untracked: !summary };
		})
		.sort((a, b) => b.views - a.views || (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
}

export function canReadAnalytics(s: Pick<ShareOnlineSettings, "analyticsProvider">): boolean {
	return s.analyticsProvider === "link-trace";
}
