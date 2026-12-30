import { describe, expect, it, vi } from "vitest";
import { TFile, type App } from "obsidian";
import { readMedia } from "../core/media";
import { registerImage, resolveVaultMedia } from "./imgs-renderer";
import { collectImages, removeLocalResources } from "./renderer";

function file(path: string) {
  const name = path.split("/").pop()!;
  return Object.assign(new TFile(), {
    path, name, basename: name.slice(0, name.lastIndexOf(".")), extension: name.split(".").pop()!,
  });
}

const note = file("notes/child.md");
const photo = file("assets/one two #3.PNG");
const root = "app://vault-id/My%20Notes";
const resource = root + "/assets/one%20two%20%233.PNG?123";

function fixture() {
  const byPath = new Map([note, photo].map(f => [f.path, f]));
  const getFileByPath = vi.fn((path: string) => byPath.get(path) ?? null);
  const getFirstLinkpathDest = vi.fn((name: string, from: string) => {
    if (name === "child") return note;
    if (name === photo.name && from === note.path) return photo;
    return null;
  });
  const app = {
    vault: { getFileByPath, adapter: { getResourcePath: () => root + "?456" }, readBinary: vi.fn() },
    metadataCache: { getFirstLinkpathDest },
  } as unknown as App;
  return { app, getFileByPath, getFirstLinkpathDest };
}

describe("vault media", () => {
  it("resolves encoded paths and vault-specific app URLs while ignoring cache timestamps", () => {
    const { app } = fixture();
    for (const src of [resource, "/assets/one%20two%20%233.PNG", photo.path]) {
      expect(resolveVaultMedia(app, src, note.path)).toBe(photo);
    }
    expect(resolveVaultMedia(app, "assets/malformed%xx.png", note.path)).toBeNull();
  });

  it("rejects foreign hosts, sibling vaults, plugin caches and external URLs without looking up files", () => {
    const { app, getFileByPath, getFirstLinkpathDest } = fixture();
    for (const src of [resource.replace("vault-id", "other"), resource.replace("Notes", "Notes2"),
      root + "/.obsidian/plugins/image-cluster/cache/image.png", root + "/a%2F..%2Ffile.png",
      "app://[broken", "file:///tmp/example.png", "https://example.org/x.png"]) {
      expect(resolveVaultMedia(app, src, note.path)).toBeNull();
    }
    expect(getFileByPath).not.toHaveBeenCalled();
    expect(getFirstLinkpathDest).not.toHaveBeenCalled();
  });

  it("does not register or read non-media files, even for extensionless wiki links", async () => {
    const { app } = fixture();
    const images = new Map<string, TFile>();
    expect(resolveVaultMedia(app, "child", "parent.md")).toBeNull();
    for (const other of [note, file("private.base"), file("private.json"), file("archive.zip")]) {
      expect(registerImage(other, images)).toBeNull();
      await expect(readMedia(app.vault, other)).rejects.toThrow("Unsupported media type");
    }
    expect(images.size).toBe(0);
    expect(app.vault.readBinary).not.toHaveBeenCalled();
  });

  it("keeps raw archive keys, encodes URLs once, and de-duplicates by path", () => {
    const images = new Map<string, TFile>();
    expect(registerImage(photo, images)).toBe("images/one%20two%20%233.PNG");
    expect(registerImage(photo, images)).toBe("images/one%20two%20%233.PNG");
    expect(registerImage(file("other/" + photo.name), images)).toBe("images/one%20two%20%233_1.PNG");
    expect(registerImage(file("demo.MP4"), images)).toBe("images/demo.MP4");
    expect([...images.keys()]).toEqual([photo.name, "one two #3_1.PNG", "demo.MP4"]);
  });

  it("uses the embedded note as link context without registering it as a picture", () => {
    const { app } = fixture();
    const images = new Map<string, TFile>();
    const attrs = new Map([["src", "app://vault-id/cache"], ["srcset", resource]]);
    const img = {
      getAttribute: (key: string) => attrs.get(key),
      setAttribute: (key: string, value: string) => attrs.set(key, value),
      removeAttribute: (key: string) => attrs.delete(key),
      closest(selector: string) {
        if (selector === ".markdown-embed[src]") return { getAttribute: () => "child#heading" };
        if (selector === ".image-embed[src]") return { getAttribute: () => photo.name };
        return null;
      },
    };
    const rootEl = { querySelectorAll: () => [img] } as unknown as HTMLElement;
    collectImages(app, file("parent.md"), rootEl, images);
    expect([...images.values()]).toEqual([photo]);
    expect(attrs.get("src")).toBe("images/one%20two%20%233.PNG");
    expect(attrs.has("srcset")).toBe(false);
  });

  it("removes remaining local resource attributes without touching public or packaged URLs", () => {
    const items = [
      { src: "app://id/cache", srcset: "img.png 1x, app://id/cache 2x", poster: "file:///tmp/cache" },
      { src: "images/a.png", srcset: "https://example.com/b.png 2x" },
    ];
    const nodes = items.map((attrs: Record<string, string>) => ({
      getAttribute: (key: string) => attrs[key],
      removeAttribute: (key: string) => delete attrs[key],
    }));
    removeLocalResources({ querySelectorAll: () => nodes } as unknown as HTMLElement);
    expect(items[0]).toEqual({});
    expect(items[1]).toEqual({ src: "images/a.png", srcset: "https://example.com/b.png 2x" });
  });
});
