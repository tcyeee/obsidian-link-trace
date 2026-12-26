import { renderRecords } from "./share-visitors";
import { describe, expect, it, vi } from "vitest";
import { renderRepublishPrompt } from "../analytics/native-stats";
import { t } from "../core/i18n";
import { compactDuration } from "./share-stats";

describe("analytics migration prompt", () => {
	it("keeps the hint, prevents duplicate uploads and allows retry", async () => {
		const button = { disabled: false, setText: vi.fn(), addEventListener: vi.fn() };
		const parent = { createDiv: vi.fn(), createEl: vi.fn(() => button) };
		const republish = vi.fn(async () => {}).mockRejectedValueOnce(new Error("offline"));
		renderRepublishPrompt(parent as unknown as HTMLElement, republish);
		expect(parent.createDiv).toHaveBeenCalledWith(expect.objectContaining({ text: t("stats.republish") }));
		expect(parent.createEl).toHaveBeenCalledWith("button", expect.objectContaining({
			text: t("popover.btn.update"), cls: expect.stringContaining("mod-cta"),
		}));
		const click = button.addEventListener.mock.calls[0][1];
		expect(click()).toBeUndefined();
		expect(button.disabled).toBe(true);
		click();
		expect(republish).toHaveBeenCalledTimes(1);
		await Promise.resolve();
		expect(button.disabled).toBe(false);
		click();
		expect(republish).toHaveBeenCalledTimes(2);
	});

	it("keeps only the hint when the popover already offers an update", () => {
		const parent = { createDiv: vi.fn(), createEl: vi.fn() };
		renderRepublishPrompt(parent as unknown as HTMLElement);
		expect(parent.createDiv).toHaveBeenCalledOnce();
		expect(parent.createEl).not.toHaveBeenCalled();
	});
});

describe("share panel reading time", () => {
	it("keeps missing measurements distinct from zero seconds", () => {
		expect(compactDuration(null)).toBe("—");
		expect(compactDuration(undefined)).toBe("—");
		expect(compactDuration(0)).toBe("0″");
	});
	it("rounds before formatting minutes and pads the seconds", () => {
		expect(compactDuration(8000)).toBe("8″");
		expect(compactDuration(59500)).toBe("1′00″");
		expect(compactDuration(125000)).toBe("2′05″");
		expect(compactDuration(204000)).toBe("3′24″");
	});
});

// The popover only needs a small subset of Obsidian's DOM helpers for record rows.
class RecordNode {
	children: RecordNode[] = [];
	hidden = false;
	attributes = new Map<string, string>();
	click?: () => void;
	constructor(readonly cls = "") {}
	createEl(_tag: string, options: { cls?: string } = {}) {
		const node = new RecordNode(options.cls);
		this.children.push(node);
		return node;
	}
	createDiv(options?: { cls?: string }) { return this.createEl("div", options); }
	createSpan(options?: { cls?: string }) { return this.createEl("span", options); }
	setAttr(key: string, value: string) { this.attributes.set(key, value); }
	setText() {}
	scrollIntoView() {}
	empty() { this.children = []; }
	get childElementCount() { return this.children.length; }
	addEventListener(_name: string, click: () => void) { this.click = click; }
	visible(): RecordNode[] {
		return this.hidden ? [] : [this, ...this.children.flatMap(n => n.visible())];
	}
}

describe("nested visit history", () => {
	function mount(count: number) {
		const root = new RecordNode();
		const entries = Array.from({ length: count }, (_, i) => ({ date: new Date(Date.now() - i * 1000) }));
		const change = vi.fn();
		const render = () => renderRecords(root as unknown as HTMLElement, entries, false, change);
		render();
		return {
			render, change,
			rows: () => root.visible().filter(n => n.cls === "opal-record-row").length,
			toggle: () => root.visible().find(n => n.cls.includes("opal-record-toggle")),
		};
	}

	it.each([0, 1, 5])("omits the disclosure for %i visits", n => {
		const panel = mount(n);
		expect(panel.rows()).toBe(n);
		expect(panel.toggle()).toBeUndefined();
	});

	it("reveals older records, collapses to five and starts collapsed on remount", () => {
		const panel = mount(24);
		expect(panel.rows()).toBe(5);
		const toggle = panel.toggle()!;
		expect(toggle.attributes.get("aria-expanded")).toBe("false");
		toggle.click!();
		expect(panel.rows()).toBe(24);
		expect(toggle.attributes.get("aria-expanded")).toBe("true");
		toggle.click!();
		expect(panel.rows()).toBe(5);
		expect(panel.change.mock.calls).toEqual([[true], [false]]);
		toggle.click!();
		panel.render();
		expect(panel.rows()).toBe(5);
	});
});
