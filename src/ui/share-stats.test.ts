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
