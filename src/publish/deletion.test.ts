import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile, type App, type PluginManifest, type WorkspaceLeaf } from "obsidian";
import ShareOnlinePlugin from "../../main";
import { ShareStatsView } from "../analytics/stats-view";
import { DEFAULT_SETTINGS } from "../ui/settings";
import { t } from "../core/i18n";
import { deletePage, uploadPage } from "./storage";
import { AliyunStore } from "./stores/aliyun-store";
import { TencentStore } from "./stores/tencent-store";
import { normalizeLedger, type LedgerEntry } from "./ledger";

const cloud = vi.hoisted(() => ({
	put: vi.fn(), head: vi.fn(), delete: vi.fn(), deleteMany: vi.fn(), listObjects: vi.fn(),
}));
const confirmLegacy = vi.hoisted(() => vi.fn());
vi.mock("../ui/confirm-legacy-deletion", () => ({ confirmLegacyDeletion: confirmLegacy }));
const notice = vi.hoisted(() => vi.fn());
const summaries = vi.hoisted(() => vi.fn());
vi.mock("../analytics/link-trace", () => ({ readSummaries: summaries }));
vi.mock("obsidian", async (original) => ({
	...await original<typeof import("obsidian")>(),
	Notice: class {
		constructor(message: string) { notice(message); }
		messageEl = { createEl: () => ({ addEventListener: vi.fn() }) };
	},
	debounce: (fn: () => void) => Object.assign(fn, { cancel: vi.fn() }),
}));

beforeEach(() => {
	vi.clearAllMocks();
	for (const store of [AliyunStore.prototype, TencentStore.prototype]) {
		vi.spyOn(store, "put").mockImplementation(cloud.put);
		vi.spyOn(store, "head").mockImplementation(cloud.head);
		vi.spyOn(store, "delete").mockImplementation(cloud.delete);
		vi.spyOn(store, "deleteMany").mockImplementation(cloud.deleteMany);
		vi.spyOn(store, "listObjects").mockImplementation(cloud.listObjects);
	}
	cloud.head.mockResolvedValue(false);
	cloud.listObjects.mockResolvedValue({ keys: [] });
});
afterEach(() => { vi.restoreAllMocks(); });

function fixture() {
	const file = Object.assign(new TFile(), { path: "Note.md", extension: "md", basename: "Note" });
	const entry: LedgerEntry = {
		name: "abc", notePath: file.path, url: "https://example.invalid/notes/abc",
		live: true, sub: false, bodyHash: "hash", publishedAt: "2026-01-01",
	};
	const files = new Map<string, TFile>();
	const fm = { share_link: entry.url, share_status: "published" };
	const getFile = (path: string) => files.get(path) ?? null;
	const write = vi.fn(async (_file: TFile, update: (data: typeof fm) => void) => update(fm));
	const events = new Map<string, (file: TFile) => void>();
	const app = {
		vault: {
			getFileByPath: getFile, getAbstractFileByPath: getFile, getMarkdownFiles: () => [...files.values()],
			on: (name: string, handler: (file: TFile) => void) => events.set(name, handler),
		},
		metadataCache: { getFileCache: () => ({ frontmatter: fm }), on: vi.fn() },
		fileManager: { processFrontMatter: write },
		workspace: { getActiveFile: () => null, getLeavesOfType: () => [], on: vi.fn() },
	} as unknown as App;
	const plugin = new ShareOnlinePlugin(app, {} as PluginManifest);
	plugin.ledger.entries.push(entry);
	Object.assign(plugin, {
		app, settings: {
			...DEFAULT_SETTINGS, storageProvider: "aliyun", exportLevel: 1,
			ossRegion: "oss-test", ossBucket: "site", ossAccessKeyId: "id", ossAccessKeySecret: "secret",
			cosRegion: "ap-test", cosBucket: "site-123", cosSecretId: "id", cosSecretKey: "secret",
			ossDomain: "https://example.invalid", cosDomain: "https://example.invalid",
		},
		persist: vi.fn(), statusBarEl: { hide: vi.fn() }, logs: { read: vi.fn() },
	});
	const view = new ShareStatsView({} as WorkspaceLeaf, plugin);
	const body = { empty: vi.fn(), createDiv: vi.fn() };
	const orphans = vi.fn();
	Object.assign(view, {
		app, contentEl: { isConnected: true }, cardsEl: {}, bodyEl: body, renderSkeleton: vi.fn(),
		renderCards: vi.fn(), renderOrphanSection: orphans, renderListHeader: vi.fn(), renderList: vi.fn(),
	});
	return { plugin, file, files, fm, entry, write, view, body, orphans, events };
}

describe("deleted shared notes", () => {
	it("refreshes an open stats view on deletion without taking the page down", async () => {
		const { plugin, file, view, events, entry } = fixture();
		const refresh = vi.spyOn(view, "refreshList");
		Object.assign(plugin.app.workspace, { getLeavesOfType: () => [{ view }] });
		Object.assign(plugin, {
			loadSettings: vi.fn(), addSettingTab: vi.fn(), addCommand: vi.fn(), registerView: vi.fn(),
			addRibbonIcon: vi.fn(), registerEvent: vi.fn(), register: vi.fn(),
			addStatusBarItem: () => ({ addClass: vi.fn(), hide: vi.fn(), addEventListener: vi.fn() }),
		});
		await plugin.onload();
		events.get("delete")!(file);
		expect(refresh).toHaveBeenCalledOnce();
		expect(notice).toHaveBeenCalledWith(t("orphan.deleted", { count: "1" }));
		expect(cloud.delete).not.toHaveBeenCalled();
		expect(entry.live).toBe(true);
	});

	it("keeps the last missing note actionable until takedown succeeds", async () => {
		const { plugin, entry, view, body, orphans, write } = fixture();
		await view.refreshList();
		expect(orphans).toHaveBeenCalledWith(body, [{ entry, kind: "note-missing" }]);
		expect(body.createDiv).not.toHaveBeenCalledWith(expect.objectContaining({ cls: "opal-stats-empty" }));
		await plugin.takeDownOrphan(entry);
		expect(cloud.delete).toHaveBeenCalledWith("notes/abc");
		expect(write).not.toHaveBeenCalled();
		expect(entry.live).toBe(false);
		expect(plugin.persist).toHaveBeenCalledOnce();
		await view.refreshList();
		expect(body.createDiv).toHaveBeenCalledWith(expect.objectContaining({ cls: "opal-stats-empty" }));
	});

	it("re-scans after a deletion during a pending analytics fetch", async () => {
		const { plugin, view, files, file, orphans } = fixture();
		files.set(file.path, file);
		plugin.settings.analyticsProvider = "link-trace";
		summaries.mockImplementationOnce(async () => {
			files.clear();
			await view.refreshList();
			return null;
		});
		await view.refresh();
		expect(summaries).toHaveBeenCalledOnce();
		expect(orphans).toHaveBeenCalled();
		expect(view["renderList"]).not.toHaveBeenCalled();
		expect(view["renderCards"]).toHaveBeenLastCalledWith(view["cardsEl"], 0, null);
	});

	it("never modifies a new share at the same path when recovering or removing the old one", async () => {
		const { plugin, file, files, fm, entry } = fixture();
		files.set(file.path, file);
		fm.share_link = "https://example.invalid/notes/new";
		await plugin.recoverOrphan(entry);
		await plugin.takeDownOrphan(entry);
		expect(fm).toEqual({ share_link: "https://example.invalid/notes/new", share_status: "published" });
		expect(entry.live).toBe(false);
	});

	it("ignores a stale takedown action after the original note has been restored", async () => {
		const { plugin, file, files, entry } = fixture();
		files.set(file.path, file);
		await plugin.takeDownOrphan(entry);
		expect(cloud.delete).not.toHaveBeenCalled();
		expect(entry.live).toBe(true);
	});

	it("closes the correct record when the file disappears during normal unpublish", async () => {
		const { plugin, file, files, entry, write } = fixture();
		files.set(file.path, file);
		cloud.delete.mockImplementationOnce(async () => files.clear());
		await plugin.unpublishFromStatsUi(file);
		expect(entry.live).toBe(false);
		expect(write).not.toHaveBeenCalled();
	});
});

describe("public domain changes", () => {
	it.each(["aliyun", "tencent"] as const)("uses the original %s bucket after reloading and changing domains", async provider => {
		const { plugin, files, file, entry, fm } = fixture();
		files.set(file.path, file);
		plugin.settings.storageProvider = provider;
		const domain = provider === "aliyun" ? "ossDomain" : "cosDomain";
		const page = await uploadPage(plugin.settings, plugin.app.vault, entry.name, "html", new Map());
		expect(page.url).toBe(fm.share_link);
		expect(page.storageBase).toBe(provider === "aliyun"
			? "https://site.oss-test.aliyuncs.com/notes" : "https://site-123.cos.ap-test.myqcloud.com/notes");
		plugin.ledger = normalizeLedger({ entries: [{ ...entry, ...page }] });
		plugin.settings[domain] = "https://new.invalid";
		cloud.listObjects.mockResolvedValueOnce({ keys: ["notes/abc/images/a.png"] });
		await plugin.unpublishFromStatsUi(file);
		expect(cloud.delete).toHaveBeenCalledWith("notes/abc");
		expect(cloud.deleteMany).toHaveBeenCalledWith(["notes/abc/images/a.png"]);
		expect(confirmLegacy).not.toHaveBeenCalled();
		expect(fm.share_status).toBe("unpublished");
		expect(plugin.ledger.entries[0].live).toBe(false);
	});

	it.each([
		{ ossRegion: "oss-elsewhere" }, { ossBucket: "other" }, { ossPrefix: "other" },
		{ storageProvider: "tencent" as const },
	])("blocks storage changes even with the same public domain %j", async changed => {
		const { plugin, entry } = fixture();
		Object.assign(entry, await uploadPage(plugin.settings, plugin.app.vault, entry.name, "html", new Map()));
		Object.assign(plugin.settings, changed);
		await expect(plugin.takeDownOrphan(entry)).rejects.toThrow(t("orphan.routeChanged"));
		expect(confirmLegacy).not.toHaveBeenCalled();
		expect(cloud.delete).not.toHaveBeenCalled();
		expect(entry.live).toBe(true);
	});

	it("recognizes the original native bucket URL after adding a custom domain", async () => {
		const { plugin, entry } = fixture();
		entry.url = "https://site.oss-test.aliyuncs.com/notes/abc";
		await plugin.takeDownOrphan(entry);
		expect(cloud.delete).toHaveBeenCalledWith("notes/abc");
		expect(confirmLegacy).not.toHaveBeenCalled();
	});

	it("accepts a domain-only edit in the note with a Unicode upload prefix", async () => {
		const { plugin, files, file, entry, fm } = fixture();
		files.set(file.path, file);
		plugin.settings.ossPrefix = "公开/notes/";
		Object.assign(entry, await uploadPage(plugin.settings, plugin.app.vault, entry.name, "html", new Map()));
		plugin.settings.ossDomain = "https://new.invalid";
		fm.share_link = "https://new.invalid/公开/notes/abc";
		await plugin.unpublishFromStatsUi(file);
		expect(cloud.delete).toHaveBeenCalledWith("公开/notes/abc");
		expect(fm.share_status).toBe("unpublished");
		expect(entry.live).toBe(false);
	});

	it("does not trust the same short name under a different path in the note", async () => {
		const { plugin, files, file, entry, fm } = fixture();
		files.set(file.path, file);
		fm.share_link = "https://new.invalid/other/abc";
		vi.spyOn(console, "error").mockImplementation(() => {});
		await plugin.unpublishFromStatsUi(file);
		expect(cloud.delete).not.toHaveBeenCalled();
		expect(fm.share_status).toBe("published");
		expect(entry.live).toBe(true);
	});

	it.each(["https://other.oss-test.aliyuncs.com/notes/abc", "https://old.invalid/other/abc",
		"https://old.invalid/notes/abc?x", "https://old.invalid/notes/../abc"])("rejects a conflicting legacy route %s", async url => {
		const { plugin } = fixture();
		await expect(deletePage(plugin.settings, "abc", url, undefined, confirmLegacy)).rejects.toThrow(t("orphan.routeChanged"));
		expect(cloud.head).not.toHaveBeenCalled();
		expect(confirmLegacy).not.toHaveBeenCalled();
		expect(cloud.delete).not.toHaveBeenCalled();
	});

	it("allows cancelling a legacy custom-domain deletion and retrying after clearing the domain", async () => {
		const { plugin, entry } = fixture();
		plugin.settings.ossDomain = "";
		entry.url += ".html";
		cloud.head.mockResolvedValue(true);
		confirmLegacy.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
		await plugin.takeDownOrphan(entry);
		expect(confirmLegacy).toHaveBeenCalledWith(plugin.app, entry.url, "https://site.oss-test.aliyuncs.com/notes/abc.html");
		expect(cloud.delete).not.toHaveBeenCalled();
		expect(entry.live).toBe(true);
		expect(notice).not.toHaveBeenCalled();
		await plugin.takeDownOrphan(entry);
		expect(cloud.delete).toHaveBeenCalledWith("notes/abc.html");
		expect(entry.live).toBe(false);
	});

	it("cleans up an old index page without deleting a flat page with the same name", async () => {
		const { plugin, entry } = fixture();
		plugin.settings.ossDomain = "https://new.invalid";
		entry.url += "/index.html";
		cloud.head.mockResolvedValue(true);
		confirmLegacy.mockResolvedValueOnce(true);
		cloud.listObjects.mockResolvedValueOnce({ keys: ["notes/abc/index.html"] });
		await plugin.takeDownOrphan(entry);
		expect(cloud.head).toHaveBeenCalledWith("notes/abc/index.html");
		expect(cloud.delete).not.toHaveBeenCalled();
		expect(cloud.deleteMany).toHaveBeenCalledWith(["notes/abc/index.html"]);
		expect(entry.live).toBe(false);
	});

	it("retries legacy cleanup when a domain changed and only attachments remain", async () => {
		const { plugin, entry } = fixture();
		plugin.settings.ossDomain = "https://new.invalid";
		const keys = ["notes/abc/images/photo.jpg"];
		cloud.head.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
		cloud.listObjects.mockResolvedValueOnce({ keys }).mockResolvedValueOnce({ keys }).mockResolvedValueOnce({ keys });
		cloud.deleteMany.mockRejectedValueOnce(new Error("403"));
		confirmLegacy.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
		await expect(plugin.takeDownOrphan(entry)).rejects.toThrow("403");
		expect(entry.live).toBe(true);
		await plugin.takeDownOrphan(entry);
		expect(cloud.deleteMany).toHaveBeenCalledTimes(2);
		expect(entry.live).toBe(false);
	});
});

describe("storage errors", () => {
	it("shows the failure in stats and allows retrying cleanup without a local note", async () => {
		const { plugin, view, entry } = fixture();
		const trigger = { addClass: vi.fn(), removeClass: vi.fn() } as unknown as HTMLElement;
		const keys = ["notes/abc/images/cover.png"];
		cloud.listObjects.mockResolvedValueOnce({ keys }).mockResolvedValueOnce({ keys });
		cloud.deleteMany.mockRejectedValueOnce(new Error("403"));
		await view["handleTakeDownOrphan"](entry, trigger);
		expect(notice).toHaveBeenCalledWith(t("toast.stopFailed", { error: "403" }));
		expect(trigger.removeClass).toHaveBeenCalledWith("is-loading");
		expect(plugin.detectOrphans()).toHaveLength(1);
		await view["handleTakeDownOrphan"](entry, trigger);
		expect(cloud.deleteMany).toHaveBeenCalledTimes(2);
		expect(notice).toHaveBeenLastCalledWith(t("orphan.takedown.done"));
		expect(plugin.detectOrphans()).toHaveLength(0);
	});

	it.each(["delete", "listObjects", "deleteMany"] as const)("keeps a retryable record on %s failure", async method => {
		const { plugin, entry } = fixture();
		if (method === "deleteMany") cloud.listObjects.mockResolvedValueOnce({ keys: ["notes/abc/index.html"] });
		cloud[method].mockRejectedValueOnce(new Error("403"));
		await expect(plugin.takeDownOrphan(entry)).rejects.toThrow("403");
		expect(plugin.detectOrphans()).toHaveLength(1);
		expect(plugin.persist).not.toHaveBeenCalled();
		expect(notice).not.toHaveBeenCalledWith(t("orphan.takedown.done"));
	});

	it("detects a partial bulk delete even when the request resolved", async () => {
		const { plugin, entry } = fixture();
		cloud.listObjects.mockResolvedValue({ keys: ["notes/abc/index.html"] });
		await expect(plugin.takeDownOrphan(entry)).rejects.toThrow(t("orphan.assetsRemain"));
		expect(entry.live).toBe(true);
	});

	it("does not target a different storage route", async () => {
		const { plugin, entry } = fixture();
		entry.url = "https://previous.invalid/notes/abc";
		await expect(plugin.takeDownOrphan(entry)).rejects.toThrow(t("orphan.routeChanged"));
		expect(cloud.delete).not.toHaveBeenCalled();
		expect(entry.live).toBe(true);
	});

	it("rejects note sources even when the export filename looks like an image", async () => {
		const { plugin, file } = fixture();
		const readBinary = vi.fn();
		Object.assign(plugin.app.vault, { readBinary });
		await expect(uploadPage(plugin.settings, plugin.app.vault, "abc", "html", new Map([["image.png", file]])))
			.rejects.toThrow("Unsupported media type");
		expect(readBinary).not.toHaveBeenCalled();
		expect(cloud.put).not.toHaveBeenCalled();
	});

	it("does not publish HTML if an image was deleted during upload", async () => {
		const { plugin } = fixture();
		const file = Object.assign(new TFile(), { path: "image.png", extension: "png" });
		Object.assign(plugin.app.vault, { readBinary: vi.fn().mockRejectedValue(new Error("missing image")) });
		await expect(uploadPage(plugin.settings, plugin.app.vault, "abc", "html", new Map([["image", file]])))
			.rejects.toThrow("missing image");
		expect(cloud.put).not.toHaveBeenCalled();
	});
});
