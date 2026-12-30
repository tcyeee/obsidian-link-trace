import { App, TFile, type Vault } from "obsidian";
import { mediaMime } from "../core/media";

/* ── Image registration helper ──────────────────────────────────────────── */

/**
 * Register an image TFile into the export map.
 * Returns its URL within the page, or null for non-media files.
 */
export function registerImage(imgFile: TFile, images: Map<string, TFile>): string | null {
  if (!mediaMime(imgFile.extension)) return null;
  for (const [name, f] of images) {
    if (f.path === imgFile.path) return `images/${encodeURIComponent(name)}`;
  }
  let name = imgFile.name;
  if (images.has(name)) {
    const ext  = imgFile.extension ? `.${imgFile.extension}` : "";
    const base = imgFile.basename;
    let i = 1;
    while (images.has(`${base}_${i}${ext}`)) i++;
    name = `${base}_${i}${ext}`;
  }
  images.set(name, imgFile);
  return `images/${encodeURIComponent(name)}`;
}

// Obsidian resource URLs use a vault-specific host and a cache-busting query.
// Never open an arbitrary local path or treat a plugin cache as a vault attachment.
function resourceFile(vault: Vault, src: string): TFile | null {
  try {
    const url = new URL(src);
    const root = new URL(vault.adapter.getResourcePath(""));
    const prefix = decodeURIComponent(root.pathname).replace(/\/$/, "") + "/";
    const path = decodeURIComponent(url.pathname);
    if (url.protocol !== root.protocol || url.host !== root.host || !path.startsWith(prefix)) return null;
    const relative = path.slice(prefix.length);
    if (relative.split(/[\\/]/).some(part => !part || part.startsWith("."))) return null;
    return vault.getFileByPath(relative);
  } catch { return null; }
}

export function resolveVaultMedia(app: App, src: string, sourcePath: string): TFile | null {
  let file: TFile | null;
  if (/^app:/i.test(src)) {
    file = resourceFile(app.vault, src);
  } else {
    if (!src || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(src)) return null;
    const path = src.replace(/^\//, "");
    const resolve = (p: string) =>
      app.vault.getFileByPath(p) ?? app.metadataCache.getFirstLinkpathDest(p, sourcePath);
    file = resolve(path);
    if (!file && path.includes("%")) {
      try { file = resolve(decodeURIComponent(path)); }
      catch { return null; }
    }
  }
  return file && mediaMime(file.extension) ? file : null;
}

/** Relative links in a transcluded note belong to that note. */
export function embedSourcePath(app: App, el: Element, sourcePath: string): string {
  const parent = el.closest(".markdown-embed[src]");
  const link = parent?.getAttribute("src")?.split("#")[0];
  if (!link) return sourcePath;
  return app.metadataCache.getFirstLinkpathDest(link, sourcePath)?.path ?? sourcePath;
}

/* ── imgs block parser ───────────────────────────────────────────────────── */

const PLAY_BADGE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16">' +
  '<path d="M8 5v14l11-7z" fill="currentColor"/></svg>';
let playBadgeSvgEl: Element | undefined;

/** Lazily parsed so module import doesn't require a DOM (e.g. under vitest's node env). */
function getPlayBadgeSvgEl(): Element {
  playBadgeSvgEl ??= new DOMParser().parseFromString(PLAY_BADGE_SVG, "image/svg+xml").documentElement;
  return playBadgeSvgEl;
}

function extensionOf(path: string): string {
  const match = path.split(/[?#]/)[0].match(/\.([a-zA-Z0-9]+)$/);
  return match ? match[1].toLowerCase() : "";
}

interface ImgsConfig {
  border: boolean;
  shadow: boolean;
}

interface ImgsBlock {
  config: ImgsConfig;
  paths:  string[];   // vault-relative paths (leading `/` stripped)
}

/**
 * Parse the raw text of an `imgs` code block.
 *
 * Format (image-cluster plugin):
 *   - Optional first line of query parameters ending with `;;`
 *     e.g. size=90&gap=5&radius=8&shadow=false&border=true;;
 *   - Remaining lines: wiki embeds            ![[vault/path|440]]
 *                      OR markdown images     ![alt](/vault/path)
 *                      OR bare vault paths     /assets/foo.webp
 */
export function parseImgsBlock(raw: string): ImgsBlock {
  // border defaults on; only an explicit `border=false` turns it off.
  const config: ImgsConfig = { border: true, shadow: false };
  const paths: string[] = [];

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Config line: ends with `;;`
    if (trimmed.endsWith(";;")) {
      const params = trimmed.slice(0, -2); // strip trailing ;;
      for (const pair of params.split("&")) {
        const [key, val] = pair.split("=").map(s => s.trim().toLowerCase());
        if (key === "border") config.border = val === "true";
        if (key === "shadow") config.shadow = val === "true";
      }
      continue;
    }

    // The optional wiki embed size or alias is not part of the vault path.
    const wikiMatch = trimmed.match(/^!\[\[([^|\]]+)(?:\|[^\]]*)?\]\]$/);
    if (wikiMatch) {
      paths.push(wikiMatch[1].trim().replace(/^\//, ""));
      continue;
    }

    // Markdown image: ![alt](/path)  or  ![alt](path)
    const mdMatch = trimmed.match(/^!\[.*?\]\((.+)\)$/);
    if (mdMatch) {
      paths.push(mdMatch[1].replace(/^\//, ""));
      continue;
    }

    // Bare path fallback: /assets/foo.webp  or  assets/foo.webp
    if (trimmed.startsWith("/") || trimmed.includes(".")) {
      paths.push(trimmed.replace(/^\//, ""));
    }
  }

  return { config, paths };
}

/* ── imgs code-block renderer ───────────────────────────────────────────── */

/**
 * Find all `code.language-imgs` blocks (image-cluster syntax), resolve each
 * path to a vault TFile, register it in `images`, and replace the
 * `<pre><code>` with a `<div class="imgs-gallery">` of thumbnails pointing
 * to the exported `images/{name}` paths.
 *
 * Plain images become `<img>`. Videos (`VIDEO_EXTENSIONS`) become a
 * `div.imgs-video-item` wrapping a muted, controls-less `<video>` (so only
 * its first frame shows, never autoplaying inline) plus a play-badge
 * overlay — the lightbox script in `page-template.ts` is what actually
 * plays them, once the user clicks through to preview.
 *
 * Applies `data-border` and `data-shadow` attributes to the gallery div
 * so CSS can style thumbnails accordingly.
 */
export function processImgsBlocks(
  app: App,
  sourceFile: TFile,
  el: HTMLElement,
  images: Map<string, TFile>
): void {
  // Transclusions bypass our Markdown preprocessing. Image Cluster stores the
  // original embed on each wrapper, while the rendered img points at its cache.
  el.querySelectorAll<HTMLElement>("pre code.language-imgs, .block-language-imgs").forEach(block => {
    const pre = block.closest("pre");
    const lines = Array.from(block.querySelectorAll<HTMLElement>("[data-img-line]"),
      item => item.dataset.imgLine).join("\n");
    if (!pre && !lines) return;
    const { config, paths } = parseImgsBlock(pre ? block.textContent ?? "" : lines);
    const sourcePath = embedSourcePath(app, block, sourceFile.path);
    const gallery = createDiv({ cls: "imgs-gallery" });
    if (config.border) gallery.dataset.border = "true";
    if (config.shadow) gallery.dataset.shadow = "true";

    for (const vaultPath of paths) {
      const imgFile = resolveVaultMedia(app, vaultPath, sourcePath);
      const src = imgFile ? registerImage(imgFile, images)
        : /^https?:\/\//i.test(vaultPath) ? vaultPath : null;
      if (!src) continue;
      const isVideo = mediaMime(imgFile?.extension ?? extensionOf(vaultPath))?.startsWith("video/");

      if (isVideo) {
        const item = createDiv({ cls: "imgs-video-item" });
        const video = createEl("video");
        video.setAttribute("muted", "");
        video.setAttribute("playsinline", "");
        video.setAttribute("preload", "metadata");
        video.setAttribute("src", src);
        item.appendChild(video);
        const badge = createSpan({ cls: "imgs-play-badge" });
        badge.appendChild(getPlayBadgeSvgEl().cloneNode(true));
        item.appendChild(badge);
        gallery.appendChild(item);
      } else {
        const img = createEl("img");
        img.setAttribute("src", src);
        img.setAttribute("alt", imgFile?.name ?? vaultPath);
        gallery.appendChild(img);
      }
    }

    (pre ?? block).replaceWith(gallery);
  });
}
