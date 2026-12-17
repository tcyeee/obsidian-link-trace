import { expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../ui/settings";
import { AliyunStore } from "./aliyun-store";

const put = vi.hoisted(() => vi.fn());
vi.mock("ali-oss", () => ({ default: class { put = put; } }));

it("never passes a local path to the OSS upload API", async () => {
	const store = new AliyunStore({
		...DEFAULT_SETTINGS, ossRegion: "oss-test", ossBucket: "test", ossAccessKeyId: "id", ossAccessKeySecret: "secret",
	});
	const options = { mime: "text/html", cacheControl: "no-cache" };
	// @ts-expect-error Exercise the runtime guard against an untyped caller.
	await expect(store.put("page", "note.md", options)).rejects.toThrow(TypeError);
	expect(put).not.toHaveBeenCalled();
	const body = Buffer.from("page content");
	await store.put("page", body, options);
	expect(put).toHaveBeenCalledExactlyOnceWith("page", body, { mime: "text/html", headers: { "Cache-Control": "no-cache" } });
});
