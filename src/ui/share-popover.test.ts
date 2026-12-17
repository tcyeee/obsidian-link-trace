import { afterEach, describe, expect, it, vi } from "vitest";
import type { App, PluginManifest, TFile } from "obsidian";
import ShareOnlinePlugin from "../../main";
import { hashBody } from "../core/note-hash";
import { uploadPage } from "../publish/storage";
import * as noteStyles from "../render/note-styles";
import { SharePopover } from "./share-popover";

vi.mock("../publish/storage", () => ({
	listPublishedNames: async () => new Set(["demo"]),
	katexBaseUrl: () => "",
	uploadPage: vi.fn(async () => "https://example.invalid/demo"),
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
		vault: { read, cachedRead: read },
		fileManager: { processFrontMatter: async (_file: TFile, change: (fm: typeof frontmatter) => void) => change(frontmatter) },
	} as unknown as App;
	const plugin = new ShareOnlinePlugin(app, {} as PluginManifest);
	const popover = new SharePopover(plugin);
	const anchor = { show: vi.fn(), toggleClass: vi.fn() } as unknown as HTMLElement;
	Object.assign(plugin, {
		app, sharePopover: popover, statusBarEl: anchor, persist: vi.fn(),
		settings: { exportLevel: 1, goatcounterEndpoint: "" },
	});
	// Keep the actual update, success, close and open paths. Replace only DOM work.
	const badges: boolean[] = [];
	vi.stubGlobal("window", { setTimeout: vi.fn() });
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
			return "https://example.invalid/demo";
		});
		await plugin.updateFromUi(file);
		await reopen();
		expect(badges).toEqual([true, true]);
		expect(frontmatter.share_hash).toBe(hashBody(changelog));
		expect(plugin.ledger.entries[0].bodyHash).toBe(hashBody(changelog));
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
