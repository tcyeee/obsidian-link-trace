# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

**Link Trace** (manifest id: `link-trace`) is a desktop-only Obsidian plugin that renders a single
Markdown note (optionally plus its directly-linked notes) into a self-contained static HTML page, then
either **exports it to a local folder** or **publishes it** (to Aliyun OSS or Tencent COS, user's choice)
as a short link and optionally tracks visits via **Link Trace Analytics** (see
[Analytics backend](#analytics-backend)).

## Commands

```bash
pnpm dev          # esbuild watch build (inline sourcemap) → main.js
pnpm build        # production build (no sourcemap) → main.js
pnpm typecheck    # tsc --noEmit
pnpm test         # vitest run (one shot)
pnpm vitest run src/core/note-hash.test.ts   # run a single test file
```

Per the user's global instructions: **after any code change, run `pnpm build` and deploy** `main.js`,
`manifest.json`, `styles.css` to the local vault at
`/Users/tcyeee/Library/Mobile Documents/iCloud~md~obsidian/Documents/Lucas/.obsidian/plugins/link-trace/`.
Enabled plugins hot-reload automatically.

Note: `package.json` `version` and `manifest.json` `version` are bumped together via the
`/obsidian-plugin-publish` flow; `manifest.json` is the source of truth users see.

## Architecture

`main.ts` is the `Plugin` subclass and orchestrator. It owns settings, the status-bar share icon, and
the publish/unpublish/update/export flows. Everything else lives in `src/`, grouped by concern:

```
src/
  render/     renderer, base-renderer, imgs-renderer, page-template, page-css  (note → self-contained HTML)
  publish/    exporter, storage, ledger, stores/{aliyun,tencent}-store         (destinations: local / cloud)
  analytics/  analytics, link-trace, stats-view, stats-detail-modal            (built-in analytics + stats page)
  ui/         share-popover, settings                                          (status-bar popover, settings tab)
  core/       note-hash, i18n                                                  (pure infra/util)
  ali-oss.d.ts, stubs/, __mocks__/                                             (ambient types, build stubs, test mock)
```

Test files (`*.test.ts`) sit next to the source they cover.

**The core pipeline** (publish and local export share it):

1. `renderer.ts` `renderNote()` — the heart of the plugin. Strips frontmatter, resolves `.base` embeds
   and ` ```dataview ` query blocks (`dataview-renderer.ts`'s `resolveDataviewBlocks`), then renders
   Markdown to a **detached DOM element** via Obsidian's own `MarkdownRenderer.render()`. It then
   post-processes that DOM: extracts/restores `$…$`/`$$…$$` math as KaTeX placeholders, polls for async
   renderers (mermaid → SVG), replaces base-embed and dataview-query placeholders (the latter via
   `runDataviewQuery`, which delegates to the real Dataview plugin's API when installed — falls back to
   showing the raw query if it isn't), wraps tables, and collects image `TFile`s while rewriting
   `img[src]` to relative `images/{name}` paths. Returns `{ html, css, images }`.
2. `exporter.ts` `prepareExport()` wraps `renderNote` + `buildHtml()` into an `ExportResult`. It also
   owns short-link **name generation** (`generateUniqueName`, base36, auto-widens near saturation) and
   **internal link rewriting** (`rewriteInternalLinks` rewrites `<a data-href>` to point at sibling
   exported pages, or to `#` when the target wasn't exported).
3. Destination:
   - `exporter.ts` `exportToLocal()` writes flat `{name}.html` files + `{name}/images/` folders to a
     user-configured absolute path (uses node `fs`/`path` — outside the vault, so `vault.adapter` can't help).
   - `storage.ts` `uploadPage` / `deletePage` push to whichever cloud is configured, via the `BlobStore`
     interface (`getStore()` picks `AliyunStore` or `TencentStore` from `settings.storageProvider`); each
     store wraps its own wire calls (`ali-oss` for Aliyun, hand-rolled HMAC-signed `requestUrl` calls for
     Tencent COS in `stores/tencent-store.ts` / `tencent-sign.ts`) behind the same put/head/list/delete
     shape, with per-type cache headers and gzip. KaTeX is **self-hosted to the bucket once**
     (`ensureKatexAssets`, versioned path, idempotent HEAD check) rather than relying on a CDN.

**Linked-notes ("sub-notes") publishing** is two-pass: render all notes and build the full
basename/path → short-name map *first*, then rewrite links and upload, so cross-links resolve. Already-
published sub-notes are reused (their existing short name is parsed back out of the URL by `extractNoteName`).

**Publish state lives in note frontmatter**, not plugin data: `share_link`, `share_time`, and
`share_hash` (a hash of the body via `note-hash.ts`). The status bar compares the live editor/disk body
hash against `share_hash` to show **published (green) vs stale** state. Frontmatter alone isn't durable
(an undo right after publish wipes it, and Sync conflict resolution can rewrite it), so `ledger.ts` keeps
an independent `LedgerEntry` per uploaded page in plugin data — the canonical record used to detect and
clean up orphaned pages (`findOrphans`) that frontmatter no longer points to.

### Key modules

- `render/base-renderer.ts` — **hand-written Obsidian Bases engine**: parses `.base` YAML, evaluates filter
  expressions / formulas, renders list/table/cards to static HTML. Deliberately not replaced by native
  rendering, since Obsidian's native Bases table view is hard-virtualized and can't be snapshotted
  into static HTML.
- `render/imgs-renderer.ts` — renders the [Image Cluster](https://github.com/musSpeaking/obsidian-image-layouts)
  `imgs` code-block gallery format.
- `render/dataview-renderer.ts` — resolves ` ```dataview ` query blocks via the community
  [Dataview](https://github.com/blacksmithgu/obsidian-dataview) plugin's own `queryMarkdown()` API
  (if installed/enabled), splicing the result back in as markdown so it renders identically to the
  rest of the page.
- `publish/ledger.ts` — the durable publish record described above (`LedgerEntry`, `findOrphans`),
  independent of note frontmatter so an undo or a Sync conflict can't orphan a live page silently.
- `analytics/analytics.ts` / `analytics/link-trace.ts` — tracking-script injection into exported HTML, and reading
  back page-view stats for the share popover. Use the built-in service; see
  [Analytics backend](#analytics-backend).
- `core/i18n.ts` — `t(key, replacements?)` translation; language set from settings. User-facing strings go here.
- `ui/settings.ts` — `ShareOnlineSettings` + settings tab, declared via `getSettingDefinitions()` (Aliyun/
  Tencent provider choice + creds, export path, link length, analytics).
- `ui/share-popover.ts` — the status-bar popover UI, including the inline publish/unpublish
  confirmation panel (main note + linked sub-note selection) that replaced the old `ShareModal`.
- `analytics/stats-view.ts` — the **share-stats page**: a dedicated `ItemView` (`VIEW_TYPE_SHARE_STATS`, opened
  via a ribbon icon + the `open-share-stats` command) listing every published share page and its
  cumulative views. The page list is the canonical local record — `collectPublishedPages()` scans all
  notes' `share_link` frontmatter (so zero-view pages still appear); view counts come from one bulk
  `readSummaries()` call, joined by full URL. Pure join/sort logic (`buildStatsRows`) lives in
  `analytics.ts` and is unit-tested.

### Analytics backend

The plugin registers pages and reads private statistics through `https://stats.viii.me/v1/`
with `https://stats.tcyeee.top/v1/` as a fallback for the same database.
Keep vault credentials in Obsidian SecretStorage. Only online pages with analytics enabled
receive a tracker. A page must be republished to replace its script. See the
[service documentation](server/analytics/README.md) for deployment and legacy shutdown notes.

### Build specifics

- esbuild bundles `main.ts` → `main.js` (CJS, es2018). `obsidian`, electron, `@codemirror/*` and node
  builtins are external.
- `ali-oss` pulls in transitive deps that call `child_process`; these are aliased to no-op **stubs** in
  `src/stubs/` (`address.js`, `win-release.js`) so the bundle works inside Obsidian. `ali-oss.d.ts`
  provides minimal typings.

### Testing

Vitest runs in node env with `obsidian` aliased to the **minimal mock** in `src/__mocks__/obsidian.ts`
(only the symbols imported by tested modules — extend it when a test needs more). Tested units are the
pure logic: `note-hash`, `analytics`, `base-renderer` (expression/filter evaluation), `dataview-renderer`
(block-matching regex, not the live Dataview API), pure helpers pulled out of `renderer.ts`
(`extractSubpathContent`, `resolveInlineBases`), `exporter`, `ledger`, and `tencent-sign` (HMAC
signature against Tencent's official worked examples). The DOM-rendering core (`renderNote` itself) is
not unit-tested since it needs a real Obsidian host.
