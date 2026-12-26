import { Vault, TFile, requestUrl } from "obsidian";
import { t } from "../core/i18n";
import { sharePath } from "../core/share-status";
import type { ShareOnlineSettings } from "../ui/settings";
import { AliyunStore } from "./stores/aliyun-store";
import { TencentStore } from "./stores/tencent-store";
import * as zlib from "zlib";

/** KaTeX version self-hosted to the bucket; embedded in the path for immutable caching. */
const KATEX_VERSION = "0.16.9";
const KATEX_CDN = `https://cdn.jsdelivr.net/npm/katex@${KATEX_VERSION}/dist`;

/** Cache headers: HTML changes on every republish, assets are content-stable. */
const HTML_CACHE = "public, max-age=300";
const IMAGE_CACHE = "public, max-age=86400";
const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";

export interface PutOptions {
	mime: string;
	cacheControl: string;
	contentEncoding?: string;
}

/** The cloud-specific wire layer. Everything else is provider-agnostic flow below. */
export interface BlobStore {
	/** Native bucket endpoint (provider, bucket and region), never the public alias. */
	readonly apiBase: string;
	/** Publish prefix, no surrounding slashes (e.g. "notes"). */
	readonly prefix: string;
	/** Whether the provider's credentials are filled in. */
	readonly isConfigured: boolean;
	put(key: string, body: Buffer, opts: PutOptions): Promise<void>;
	head(key: string): Promise<boolean>;
	listObjects(prefix: string, delimiter?: string): Promise<{ keys: string[]; commonPrefixes: string[] }>;
	delete(key: string): Promise<void>;
	deleteMany(keys: string[]): Promise<void>;
	/** Full public URL for a stored key. */
	publicUrl(key: string): string;
}

export interface LogObject {
	key: string;
	size: number;
	etag: string;
}

export interface LogStore {
	loggingXml(body?: string): Promise<string>;
	bucketAccess(): Promise<{ owner: string; private: boolean }>;
	listLogs(prefix: string, marker: string): Promise<{ files: LogObject[]; next?: string }>;
	readLog(key: string): Promise<Buffer>;
}

export function getStore(settings: ShareOnlineSettings): BlobStore & LogStore {
	return settings.storageProvider === "tencent"
		? new TencentStore(settings)
		: new AliyunStore(settings);
}

function getMimeType(ext: string): string {
	const map: Record<string, string> = {
		png:  "image/png",
		jpg:  "image/jpeg",
		jpeg: "image/jpeg",
		gif:  "image/gif",
		webp: "image/webp",
		svg:  "image/svg+xml",
		bmp:  "image/bmp",
		avif: "image/avif",
		mp4:  "video/mp4",
		webm: "video/webm",
		mov:  "video/quicktime",
		m4v:  "video/x-m4v",
		ogv:  "video/ogg",
	};
	return map[ext.toLowerCase()] ?? "application/octet-stream";
}

/** Public URL of the self-hosted KaTeX directory (hosts katex.min.css/js + fonts). */
export function katexBaseUrl(settings: ShareOnlineSettings): string {
	const store = getStore(settings);
	return store.publicUrl(`${store.prefix}/_assets/katex/${KATEX_VERSION}`);
}

/**
 * Ensure self-hosted KaTeX assets exist, fetching them from the CDN once on first
 * use. Idempotent: a HEAD on the CSS (uploaded last, as the completion marker)
 * short-circuits when already present.
 */
export async function ensureKatexAssets(settings: ShareOnlineSettings): Promise<void> {
	const store = getStore(settings);
	const dir = `${store.prefix}/_assets/katex/${KATEX_VERSION}`;
	const cssKey = `${dir}/katex.min.css`;

	if (await store.head(cssKey)) return; // already provisioned

	const cssText = (await requestUrl({ url: `${KATEX_CDN}/katex.min.css` })).text;

	// Every modern browser uses woff2; only mirror the woff2 fonts the CSS references.
	const fonts = new Set<string>();
	for (const m of cssText.matchAll(/url\(fonts\/([^)]+?\.woff2)\)/g)) fonts.add(m[1]);
	for (const font of fonts) {
		const data = (await requestUrl({ url: `${KATEX_CDN}/fonts/${font}` })).arrayBuffer;
		await store.put(`${dir}/fonts/${font}`, Buffer.from(data), {
			mime: "font/woff2",
			cacheControl: IMMUTABLE_CACHE,
		});
	}

	const js = (await requestUrl({ url: `${KATEX_CDN}/katex.min.js` })).arrayBuffer;
	await store.put(`${dir}/katex.min.js`, Buffer.from(js), {
		mime: "application/javascript; charset=utf-8",
		cacheControl: IMMUTABLE_CACHE,
	});

	// CSS uploaded last: doubles as the "fully provisioned" marker for the HEAD above.
	await store.put(cssKey, Buffer.from(cssText, "utf-8"), {
		mime: "text/css; charset=utf-8",
		cacheControl: IMMUTABLE_CACHE,
	});
}

/**
 * Names of all already-published notes under the configured prefix. Seeds the
 * unique-name generator so a new publish never overwrites an unrelated note.
 * Best-effort: empty set if unconfigured or the request fails.
 */
export async function listPublishedNames(settings: ShareOnlineSettings): Promise<Set<string>> {
	const store = getStore(settings);
	const names = new Set<string>();
	if (!store.isConfigured) return names;

	const prefix = store.prefix.replace(/\/$/, "") + "/";
	try {
		const { keys, commonPrefixes } = await store.listObjects(prefix, "/");
		// The note's HTML lives at `${prefix}${name}` (an object); its images sit
		// under `${prefix}${name}/` (a common prefix). Collect both.
		for (const k of keys) {
			const n = k.slice(prefix.length).replace(/\/.*$/, "");
			if (n) names.add(n);
		}
		for (const p of commonPrefixes) {
			const n = p.slice(prefix.length).replace(/\/$/, "");
			if (n) names.add(n);
		}
	} catch (err: unknown) {
		console.warn("[link-trace] 读取已发布页面列表失败，本次仅在发布范围内去重", err);
	}
	return names;
}

export interface UploadedPage {
	url: string;
	storageBase: string;
}

function storageBase(store: BlobStore): string {
	return `${store.apiBase}/${store.prefix}`;
}

/** Record the exact store used for the upload, even if settings change while it runs. */
export async function uploadPage(
	settings: ShareOnlineSettings,
	vault: Vault,
	noteName: string,
	html: string,
	images: Map<string, TFile>
): Promise<UploadedPage> {
	const store = getStore(settings);
	if (!store.isConfigured) throw new Error("请先在设置中填写存储配置信息");

	const prefix = store.prefix;
	for (const [exportName, imgFile] of images) {
		const data = await vault.readBinary(imgFile);
		await store.put(`${prefix}/${noteName}/images/${exportName}`, Buffer.from(data), {
			mime: getMimeType(imgFile.extension),
			cacheControl: IMAGE_CACHE,
		});
	}

	// Publish the page last so a missing local image cannot leave live HTML
	// behind before the caller gets its URL and records it in the ledger.
	await store.put(`${prefix}/${noteName}`, zlib.gzipSync(Buffer.from(html, "utf-8")), {
		mime: "text/html; charset=utf-8",
		cacheControl: HTML_CACHE,
		contentEncoding: "gzip",
	});
	return { url: store.publicUrl(`${prefix}/${noteName}`), storageBase: storageBase(store) };
}

/** Delete HTML and peer assets. False means the user cancelled a legacy route check. */
export async function deletePage(
	settings: ShareOnlineSettings,
	noteName: string,
	url: string,
	publishedBase?: string,
	confirmLegacy?: (target: string) => Promise<boolean>,
): Promise<boolean> {
	if (settings.storageProvider === "none") throw new Error(t("notice.noRoute"));
	const store = getStore(settings);
	if (!store.isConfigured) throw new Error(t("notice.routeNotConfigured"));
	const mismatch = new Error(t("orphan.routeChanged"));
	if (!/^[a-zA-Z0-9_-]+$/.test(noteName)) throw mismatch;
	if (publishedBase !== undefined && publishedBase !== storageBase(store)) throw mismatch;

	const key = `${store.prefix}/${noteName}`;
	const suffix = url.endsWith("/index.html") ? "/index.html" : url.endsWith(".html") ? ".html" : "";
	const pageKey = key + suffix;
	const target = `${store.apiBase}/${pageKey}`;
	const folderPrefix = key + "/";
	if (url !== store.publicUrl(pageKey) && url !== target) {
		// Only the public origin may differ. Never follow a link from frontmatter.
		if (sharePath(url) !== "/" + pageKey) throw mismatch;

		if (publishedBase === undefined) {
			// Older custom domains don't identify a bucket. Never silently delete a
			// same-named page elsewhere. A retry may only have assets left to remove.
			let old: URL;
			try { old = new URL(url); } catch { throw mismatch; }
			if (/\.(aliyuncs\.com|myqcloud\.com)$/i.test(old.hostname) || !confirmLegacy) throw mismatch;
			if (!await store.head(pageKey) && !(await store.listObjects(folderPrefix)).keys.length) throw mismatch;
			if (!await confirmLegacy(target)) return false;
		}
	}

	// Legacy index.html is inside the folder. Leave any unrelated flat key alone.
	if (suffix !== "/index.html") await store.delete(pageKey);
	const { keys } = await store.listObjects(folderPrefix);
	if (!keys.length) return true;
	for (let i = 0; i < keys.length; i += 1000) {
		await store.deleteMany(keys.slice(i, i + 1000));
	}
	// Quiet bulk deletes can return HTTP 200 with per-object failures.
	if ((await store.listObjects(folderPrefix)).keys.length) throw new Error(t("orphan.assetsRemain"));
	return true;
}
