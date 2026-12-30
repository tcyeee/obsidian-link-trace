import { afterEach, describe, expect, it, vi } from "vitest";
import type { App, PluginManifest, Setting, SettingGroup, TFile } from "obsidian";
import ShareOnlinePlugin from "../../main";
import { hashBody } from "../core/note-hash";
import { pageId } from "../analytics/link-trace";
import { exportToZip } from "../publish/exporter";
import { uploadPage } from "../publish/storage";
import * as noteStyles from "../render/note-styles";
import { ShareOnlineSettingTab } from "./settings";
import { SharePopover } from "./share-popover";

const request = vi.hoisted(() => vi.fn());
vi.mock("obsidian", async (importOriginal) => ({
	...await importOriginal<typeof import("obsidian")>(),
	requestUrl: request,
}));

const uploaded = vi.hoisted(() => ({
	url: "https://example.invalid/demo", storageBase: "https://example.oss-test.aliyuncs.com/notes",
}));
vi.mock("../publish/storage", () => ({
	getStore: () => ({ prefix: "notes", publicUrl: (key: string) => "https://example.invalid/" + key }),
	listPublishedNames: async () => new Set(["demo"]),
	katexBaseUrl: () => "",
	uploadPage: vi.fn(async () => uploaded),
}));
vi.mock("../render/renderer", () => ({
	renderNote: async (_app: App, _file: TFile, raw: string) => ({
		html: "<p>demo</p>", styles: noteStyles.readNoteStyles(raw), images: new Map(),
	}),
}));

// Roughly 24k words. Keep the long note in memory and vary one input at a time.
const changelog = Array.from({ length: 200 }, (_, i) => [
	`## v2.${i}`, "### Changes", "#### Details",
	"Improved the view and fixed scrolling. ".repeat(18),
	"> [!note] Preview", "> New layout", "",
	"![[preview.png]]", "| Version | Status |", "| --- | --- |", `| 2.${i} | Ready |`, "---",
].join("\n")).join("\n");

function fixture({ eol = "\n", bom = "", title = "Demo", preview = false } = {}) {
	const file = { basename: "Demo", path: "Demo.md", extension: "md" } as TFile;
	const frontmatter: Record<string, unknown> = {
		title, share_link: "https://example.invalid/demo", share_time: "2026-01-01",
		share_hash: "old123", share_status: "published", share_views: 42,
	};
	const note = { body: changelog, draft: "" };
	const raw = () => {
		const fields = Object.entries(frontmatter).map(([k, v]) => `${k}: ${v}`);
		return bom + ["---", ...fields, "---", note.body].join("\n");
	};
	const view = {
		file, getMode: () => preview ? "preview" : "source",
		editor: { getValue: () => preview ? "" : raw() + note.draft },
	};
	const read = async () => raw().replace(/\n/g, eol);
	const app = {
		workspace: { getActiveFile: () => file, getActiveViewOfType: () => view, getLeavesOfType: () => [] },
		metadataCache: { getFileCache: () => ({ frontmatter }) },
		vault: { read, cachedRead: read, getFileByPath: (path: string) => path === file.path ? file : null },
		fileManager: { processFrontMatter: async (_file: TFile, change: (fm: typeof frontmatter) => void) => change(frontmatter) },
	} as unknown as App;
	const plugin = new ShareOnlinePlugin(app, {} as PluginManifest);
	const popover = new SharePopover(plugin);
	const anchor = { show: vi.fn(), toggleClass: vi.fn() } as unknown as HTMLElement;
	Object.assign(plugin, {
		app, sharePopover: popover, statusBarEl: anchor, persist: vi.fn(),
		settings: { exportLevel: 1, analyticsProvider: "off" },
	});
	// Keep the actual update, success, close and open paths. Replace only DOM work.
	const badges: boolean[] = [];
	vi.stubGlobal("window", { setTimeout: vi.fn(), clearTimeout: vi.fn() });
	Object.assign(popover, {
		showProgress: vi.fn(), position: vi.fn(), registerDismiss: vi.fn(),
		ensureCard() {
			this.el = { classList: { remove: vi.fn() } };
			return this.el;
		},
		renderPublished(_card: unknown, _file: TFile, _url: string, _date: Date, stale: boolean) {
			badges.push(stale);
		},
	});
	async function reopen() {
		popover.close();
		await popover.toggle(anchor);
	}
	return { plugin, file, note, frontmatter, badges, reopen };
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("update → success card → reopen", () => {
	it.each([
		["LF control", {}],
		["CRLF on disk and LF in the editor", { eol: "\r\n" }],
		["leading BOM", { bom: "\uFEFF" }],
		["dashes in a property", { title: '"Demo --- changes"' }],
		["reading mode with an inactive editor", { preview: true }],
	] as const)("tracks the body across metadata rewrites: %s", async (_, options) => {
		const { plugin, file, note, frontmatter, badges, reopen } = fixture(options);
		await reopen();
		await plugin.updateFromUi(file);
		expect(frontmatter.share_time).not.toBe("2026-01-01");
		await reopen();
		expect(badges).toEqual([true, false, false]);
		expect(frontmatter.share_hash).toBe(hashBody(changelog));
		expect(plugin.ledger.entries[0].bodyHash).toBe(frontmatter.share_hash);
		expect(plugin.ledger.entries[0].storageBase).toBe(uploaded.storageBase);
		frontmatter.share_views = 43;
		await reopen();
		expect(badges[3]).toBe(false);
		note.body += "\n#### New entry";
		await reopen();
		expect(badges[4]).toBe(true);
		await plugin.updateFromUi(file);
		await reopen();
		expect(badges.slice(5)).toEqual([false, false]);
	});

	it("ignores line-ending differences but detects CSS changes after publishing", async () => {
		const { plugin, file, badges, reopen } = fixture({ eol: "\r\n" });
		const styles: noteStyles.NoteStyles = { classes: ["report"], css: ".report { color: red; }", theme: "" };
		const readStyles = vi.spyOn(noteStyles, "readNoteStyles").mockReturnValue(styles);
		await plugin.updateFromUi(file);
		await reopen();
		readStyles.mockReturnValue({ ...styles, css: ".report { color: blue; }" });
		await reopen();
		expect(badges).toEqual([false, false, true]);
	});

	it("keeps a concurrent edit pending even on the success card", async () => {
		const { plugin, file, note, frontmatter, badges, reopen } = fixture();
		vi.mocked(uploadPage).mockImplementationOnce(async () => {
			note.body += "\nNew edit";
			return uploaded;
		});
		await plugin.updateFromUi(file);
		await reopen();
		expect(badges).toEqual([true, true]);
		expect(frontmatter.share_hash).toBe(hashBody(changelog));
		expect(plugin.ledger.entries[0].bodyHash).toBe(hashBody(changelog));
	});

	it.each(["deleted", "replaced", "write failed"])("retains an uploaded page if the local note is %s", async scenario => {
		const { plugin, file } = fixture();
		const url = "https://example.invalid/demo";
		const write = vi.spyOn(plugin.app.fileManager, "processFrontMatter");
		vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = vi.spyOn(plugin.sharePopover, "showError").mockImplementation(() => {});
		vi.mocked(uploadPage).mockImplementationOnce(async () => {
			if (scenario === "write failed") write.mockRejectedValueOnce(new Error("File not found"));
			else vi.spyOn(plugin.app.vault, "getFileByPath").mockReturnValue(scenario === "deleted" ? null : { ...file });
			return uploaded;
		});
		await plugin.updateFromUi(file);
		expect(plugin.ledger.entries).toMatchObject([{ notePath: file.path, url, live: true }]);
		expect(plugin.persist).toHaveBeenCalledOnce();
		if (scenario === "write failed") expect(plugin.persist).toHaveBeenCalledBefore(write);
		else expect(write).not.toHaveBeenCalled();
		expect(failure).toHaveBeenCalledWith(expect.anything(), expect.stringContaining(url));
	});

	it("handles digit-only hashes parsed as numbers and treats missing hashes as stale", async () => {
		const { plugin, file, note, frontmatter } = fixture();
		note.body = "## v1.5841\n\nSynthetic release notes.";
		frontmatter.share_hash = 833315;
		expect(await plugin.isStale(file)).toBe(false);
		delete frontmatter.share_hash;
		expect(await plugin.isStale(file)).toBe(true);
	});

	it("detects unsaved edits and their undo", async () => {
		const { plugin, file, note, reopen, badges } = fixture();
		await plugin.updateFromUi(file);
		note.draft = " extra";
		await reopen();
		note.draft = "";
		await reopen();
		expect(badges).toEqual([false, true, false]);
	});
});

describe("analytics publication boundaries", () => {
	const goatcounterEndpoint = "https://stats.viii.me/count";

	it.each([
		[null, "off"],
		[{ analyticsProvider: "off", goatcounterEndpoint }, "off"],
		[{ analyticsEnabled: false, goatcounterEndpoint }, "off"],
		[{ goatcounterEndpoint: "  " }, "off"],
		[{ goatcounterEndpoint }, "link-trace"],
		[{ analyticsProvider: "goatcounter", goatcounterEndpoint }, "link-trace"],
		[{ analyticsProvider: "link-trace", goatcounterEndpoint }, "link-trace"],
		[{ analyticsProvider: "goatcounter", goatcounterEndpoint: "https://custom.example/count" }, "off"],
	] as const)("normalizes analytics for %j to %s without network access", async (settings, expected) => {
		const { plugin } = fixture();
		const before = request.mock.calls.length;
		Object.assign(plugin, { loadData: async () => settings });
		await plugin.loadSettings();
		expect(plugin.settings.analyticsProvider).toBe(expected);
		expect(plugin.settings).not.toHaveProperty("goatcounterEndpoint");
		expect(request.mock.calls).toHaveLength(before);
	});

	it("persists migration once without losing the ledger or storage settings", async () => {
		const { plugin } = fixture();
		const ledger = { version: 1, entries: [{
			name: "demo", notePath: "Demo.md", url: "https://example.invalid/demo",
			bodyHash: "abc123", publishedAt: "2026-01-01", live: true, sub: false,
		}] };
		let saved: unknown = { ledger, settings: {
			analyticsProvider: "goatcounter", goatcounterEndpoint, goatcounterApiToken: "old-token",
			storageProvider: "tencent", cosBucket: "demo",
		} };
		const saveData = vi.fn((data: unknown) => { saved = data; });
		Object.assign(plugin, {
			loadData: async () => saved, saveData, persist: ShareOnlinePlugin.prototype.persist,
		});
		await plugin.loadSettings();
		await plugin.loadSettings();
		expect(saveData).toHaveBeenCalledTimes(1);
		expect(saved).toMatchObject({ ledger, settings: {
			analyticsProvider: "link-trace", storageProvider: "tencent", cosBucket: "demo",
		} });
		expect(JSON.stringify(saved)).not.toMatch(/goatcounter|old-token/i);
	});

	it("never falls back to the legacy backend if saving the upgrade fails", async () => {
		const { plugin } = fixture();
		Object.assign(plugin, {
			loadData: async () => ({ settings: { analyticsProvider: "goatcounter", goatcounterEndpoint } }),
			persist: vi.fn().mockRejectedValue(new Error("read-only")),
		});
		await plugin.loadSettings();
		expect(plugin.settings.analyticsProvider).toBe("link-trace");
		expect(plugin.settings).not.toHaveProperty("goatcounterEndpoint");
	});

	it("reveals optional Agent settings only after enabling built-in analytics", async () => {
		const { plugin } = fixture();
		Object.assign(plugin, { loadData: async () => null });
		await plugin.loadSettings();
		Object.assign(plugin, { logs: { reset: vi.fn() } });
		const tab = new ShareOnlineSettingTab(plugin.app, plugin);
		Object.assign(tab, { update: vi.fn(), containerEl: { querySelector: () => null } });
		const groups = tab.getSettingDefinitions();
		const group = groups[groups.length - 1];
		if (!("type" in group) || group.type !== "group") throw new Error("Missing analytics group");
		expect(group.items).toHaveLength(1);
		const row = group.items[0];
		expect(JSON.stringify(row)).not.toMatch(/https?:|GoatCounter|Rust|密钥|服务地址/);
		let change: (enabled: boolean) => Promise<void>;
		const toggle = {
			setValue: vi.fn().mockReturnThis(),
			setDisabled: vi.fn().mockReturnThis(),
			onChange: (callback: typeof change) => { change = callback; },
		};
		const setting = { addToggle: (render: (control: typeof toggle) => void) => render(toggle) };
		if (!("render" in row) || !row.render) throw new Error("Missing analytics toggle");
		row.render(setting as unknown as Setting, {} as SettingGroup);
		expect(toggle.setValue).toHaveBeenCalledWith(false);
		await change(true);
		expect(plugin.settings.analyticsProvider).toBe("link-trace");
		const enabled = tab.getSettingDefinitions();
		expect(JSON.stringify(enabled.slice(0, -1))).not.toContain("Agent");
		const stats = enabled[enabled.length - 1];
		if (!("type" in stats) || stats.type !== "group") throw new Error("Missing analytics group");
		expect(stats.items).toHaveLength(2);
		expect(plugin.settings).not.toHaveProperty("visitDetails");
		const agent = stats.items[1];
		if (!("render" in agent) || !agent.render) throw new Error("Missing Agent entry");
		expect(agent.name).toBe("统计 Agent 访问");
		const masterChange = change;
		const before = request.mock.calls.length;
		toggle.setValue.mockClear();
		const extra = { setIcon: vi.fn().mockReturnThis(), setTooltip: vi.fn().mockReturnThis(), onClick: vi.fn() };
		agent.render({
			...setting, settingEl: { addClass: vi.fn() }, infoEl: { addEventListener: vi.fn() },
			addExtraButton: (render: (control: typeof extra) => void) => render(extra),
		} as unknown as Setting, {} as SettingGroup);
		await change(true);
		const page = tab.getSettingDefinitions();
		expect(page).toMatchObject([{ type: "group", cls: "opal-log-page" }]);
		expect(plugin.settings.agentLogs).toBeUndefined();
		expect(plugin.persist).toHaveBeenCalledTimes(1);
		expect(request.mock.calls).toHaveLength(before);
		// Programmatic changes after onChange is installed can trigger a second callback.
		expect(toggle.setValue).toHaveBeenCalledExactlyOnceWith(false);
		const header = page[0];
		if (!("type" in header) || header.type !== "group") throw new Error("Missing Agent settings");
		const back = header.items[0];
		if (!("render" in back) || !back.render) throw new Error("Missing back button");
		const button = { setButtonText: vi.fn().mockReturnThis(), onClick: vi.fn(), buttonEl: { addClass: vi.fn() } };
		back.render({ addButton: (render: (control: typeof button) => void) => render(button) } as unknown as Setting, {} as SettingGroup);
		button.onClick.mock.calls[0][0]();
		expect(tab.getSettingDefinitions()).toHaveLength(groups.length);
		await masterChange(false);
		expect(plugin.settings.analyticsProvider).toBe("off");
		expect(JSON.stringify(tab.getSettingDefinitions())).not.toContain("Agent");
		expect(plugin.persist).toHaveBeenCalledTimes(2);
	});

	it.each(["link-trace", "goatcounter"])("publishes only the built-in tracker after loading %s", async (analyticsProvider) => {
		const { plugin, file } = fixture();
		const token = "c".repeat(64);
		const origin = "https://stats.viii.me";
		Object.assign(plugin.app, { secretStorage: { getSecret: () => token } });
		Object.assign(plugin, { loadData: async () => ({
			settings: { analyticsProvider, goatcounterEndpoint, analyticsOrigin: "https://stale.invalid" },
		}) });
		await plugin.loadSettings();
		expect(plugin.settings).not.toHaveProperty("analyticsOrigin");
		request.mockResolvedValueOnce({ status: 204 });
		await plugin.updateFromUi(file);
		const id = pageId(token, "https://example.invalid/notes/demo");
		expect(request).toHaveBeenCalledWith(expect.objectContaining({ url: origin + "/v1/pages/" + id + "?details=true", method: "PUT" }));
		const calls = vi.mocked(uploadPage).mock.calls;
		const html = calls[calls.length - 1][3];
		expect(html).toContain(origin + "/v1/collect/" + id);
		expect(html).toContain("https://stats.tcyeee.top/v1/collect/" + id);
		expect(html).not.toContain(token);
		expect(html).not.toContain("data-goatcounter");
	});

	it("replaces the old disabled details setting with server-confirmed IP tracking on republish", async () => {
		const { plugin, file } = fixture();
		Object.assign(plugin.app, { secretStorage: { getSecret: () => "c".repeat(64) } });
		Object.assign(plugin, { loadData: async () => ({ settings: { analyticsProvider: "link-trace", visitDetails: false } }) });
		await plugin.loadSettings();
		expect(plugin.settings).not.toHaveProperty("visitDetails");
		expect(plugin.persist).toHaveBeenCalledTimes(1);
		for (const enabled of [false, true]) {
			request.mockResolvedValueOnce({ status: 204, headers: {
				"x-link-trace-reading": "1", "x-link-trace-details": enabled ? "1" : "0",
			} });
			await plugin.updateFromUi(file);
			const calls = vi.mocked(uploadPage).mock.calls;
			const html = calls[calls.length - 1][3];
			expect(html).toContain(`(url,body,randomId,post,${enabled})`);
			expect(html).not.toContain("link-trace-notice");
		}
	});

	it("keeps disabled pages free of trackers even when the old endpoint is present", async () => {
		const { plugin, file } = fixture();
		Object.assign(plugin, { loadData: async () => ({ settings: { analyticsProvider: "off", goatcounterEndpoint, visitDetails: true } }) });
		await plugin.loadSettings();
		const before = request.mock.calls.length;
		await plugin.updateFromUi(file);
		expect(request.mock.calls).toHaveLength(before);
		const calls = vi.mocked(uploadPage).mock.calls;
		expect(calls[calls.length - 1][3]).not.toMatch(/data-goatcounter|data-collect|<aside class="link-trace-notice"/);
	});

	it("still publishes without a tracker when enrollment is unavailable", async () => {
		const { plugin, file } = fixture();
		Object.assign(plugin.settings, {
			analyticsProvider: "link-trace",
			goatcounterEndpoint: "https://example.invalid/count",
		});
		const calls = vi.mocked(uploadPage).mock.calls;
		const before = calls.length;
		await plugin.updateFromUi(file);
		expect(calls.length).toBe(before + 1);
		expect(calls[before][3]).not.toMatch(/data-goatcounter|data-collect|<aside class="link-trace-notice"/);
	});

	it("never adds a tracker to local exports", async () => {
		const { plugin, file } = fixture();
		const { result } = await exportToZip(plugin.app, plugin.app.vault, file);
		expect(result.html).not.toMatch(/data-goatcounter|data-collect|<aside class="link-trace-notice"/);
	});
});
