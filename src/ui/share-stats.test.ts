import { describe, expect, it } from "vitest";
import { compactDuration } from "./share-stats";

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
