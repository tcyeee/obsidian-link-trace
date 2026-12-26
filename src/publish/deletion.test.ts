import { beforeEach, describe, expect, it, vi } from "vitest";
import { TFile, type App, type PluginManifest, type WorkspaceLeaf } from "obsidian";
import ShareOnlinePlugin from "../../main";
import { ShareStatsView } from "../analytics/stats-view";
import { DEFAULT_SETTINGS } from "../ui/settings";
import { t } from "../core/i18n";
import { uploadPage } from "./storage";

const cloud = vi.hoisted(() => ({
	put: vi.fn(), delete: vi.fn(), deleteMany: vi.fn(), listObjects: vi.fn(),
}));
const notice = vi.hoisted(() => vi.fn());
const summaries = vi.hoisted(() => vi.fn());
vi.mock("../analytics/link-trace", () => ({ readSummaries: summaries }));
vi.mock("./stores/aliyun-store", () => ({
	AliyunStore: class {
		constructor() { Object.assign(this, cloud); }
		prefix = "notes";
		isConfigured = true;
		publicUrl(key: string) { return "https://example.invalid/" + key; }
	},
}));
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
	cloud.listObjects.mockResolvedValue({ keys: [] });
});

function fixture() {
	const file = Object.assign(new TFile(), { path: "Note.md", extension: "md", basename: "Note" });
	const entry = {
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
		app, settings: { ...DEFAULT_SETTINGS, storageProvider: "aliyun", exportLevel: 1 },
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

	it("does not publish HTML if an image was deleted during upload", async () => {
		const { plugin, file } = fixture();
		Object.assign(plugin.app.vault, { readBinary: vi.fn().mockRejectedValue(new Error("missing image")) });
		await expect(uploadPage(plugin.settings, plugin.app.vault, "abc", "html", new Map([["image", file]])))
			.rejects.toThrow("missing image");
		expect(cloud.put).not.toHaveBeenCalled();
	});
});
