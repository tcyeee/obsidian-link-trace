# Link Trace

Planning a sunset walk? Turn your Obsidian note into a web page. Send a **ZIP** for offline reading or share a **short link** you can update if plans change.

![Example export of Lighthouse walk. The Markdown on the left becomes an offline page on the right, with the lighthouse picture, bold meeting times and a highlighted camera reminder.](docs/images/offline-en.png)

*Fictional itinerary and exported page, side by side. Your friends don’t need Obsidian.*

**Obsidian 1.13.0+ · Desktop only** · [简体中文](README.zh.md)

## Install

Open **Settings → Community plugins → Browse**, search for [Link Trace](https://obsidian.md/plugins?id=link-trace), then select **Install** and **Enable**. To switch from Chinese to English, go to **Settings → Link Trace → 语言 / Language**.

Alternatively, download `main.js`, `manifest.json` and `styles.css` from the same [GitHub release](https://github.com/tcyeee/obsidian-link-trace/releases/latest). Put all three in `.obsidian/plugins/link-trace/` inside your vault, restart Obsidian and enable the plugin.

## Try one note offline

1. Open a Markdown note with a heading, a meeting time and a local picture.
2. Choose **Export as ZIP** from the status bar’s **Share note** menu or the command palette.
3. Unzip the archive. Open the top-level `.html` file in a browser (`ufl.html` above). Check the picture, then send the whole ZIP.

Link Trace generates a random filename. For a single note, you can rename the page to **`index.html`** before opening it. Leave the image folder in place with its original name. In multi-page exports, renaming files breaks links.

ZIPs are static copies. They require no hosting and contain no visit tracker. Remote images and math rendered with KaTeX from jsDelivr may need internet access.

### Include the trail map

By default, the ZIP contains just the current note and its assets. Add `[[Trail map]]` and set **Settings → Link Trace → Export depth** to **Level 2** so friends can click through to directly linked notes. Level 3 follows links one step further.

**Check the ZIP before sending.** Linked notes are packed automatically at the chosen depth, including matches from embedded Bases. Check pictures, embeds and query results for private information.

## Publish a link you can update

1. In **Settings → Link Trace → Publish route**, choose Aliyun OSS or Tencent COS. Use a bucket with public reads and private writes. Enter the region, bucket, credentials and upload prefix. Set a custom domain and check the URL preview. The provider’s default domain may trigger a download. [Hosting setup](docs/publishing.md)
2. Click the share icon → **Publish Note**. Check the attachments and selected sub-pages (up to 50), then click **Confirm Publish**. **Anyone with the link can open the page.** Link Trace copies the URL to your clipboard.
3. The icon turns green. Use the panel to open or copy the link, **Re-publish** edits at the same URL or **Stop sharing** selected pages. Saved copies remain available.

Keep the plugin’s `data.json` private. It holds your cloud credentials. Deleting a note or its share properties leaves the page online.

## Did anyone open the link?

Basic analytics is off by default and requires no bucket logs. Turn on **Settings → Link Trace → Share Analytics → Enable visit statistics**, then publish. **Re-publish existing pages** to add or remove the tracker after changing this setting.

- Open the share panel for the last visit, daily views and estimated visitors over 14 days. Choose **See more** for 7, 14 or 30 days, average active reading time, the share of visits reaching the end and the five latest visits.
- Click the bar chart in the ribbon or run **Open share stats page** to sort pages by last visit and find pages with no views. See the [page and share panel](docs/images/link-trace.png) and [publishing steps](docs/images/publish.png) with simulated statistics.

**These figures can’t identify a reader or prove they read the note.** Refreshes and your own visits count. Script blockers can hide visits. Timing pauses in the background or after 30 seconds of inactivity. Jumping to the end or fitting the whole note on one screen can count as reaching the end.

### What gets recorded?

- Tracked pages report visits to the [Link Trace analytics service](server/analytics/README.md) at `stats.viii.me`. Each page uses a separate random ID in browser local storage for 30 days. Changing devices or clearing storage can double-count a visitor. People sharing a browser can count as one. Blocking local storage still allows views and reading activity to be recorded.
- The service retains lifetime views and up to 30 UTC days of trends and visit details, including time, active duration, furthest progress, device type and province when available. The analytics app doesn’t store raw IP addresses, titles, note contents or full URLs. Network requests still transmit IP addresses and proxies may log them. Taking a page down leaves historical counts intact.
- When you first publish with analytics on, Link Trace registers your vault. If registration fails, the page goes live without tracking. Re-publish later to retry. The vault’s analytics credential is stored in Obsidian SecretStorage and can’t be recovered if lost. GoatCounter history doesn’t transfer. [Data retention and upgrade guide](docs/publishing.md#what-analytics-stores)

## Agent visits (optional)

Enable visit statistics, then open **Settings → Link Trace → Share Analytics → Track agent visits → Check and connect**. The bottom of each report shows agent visits and the last visit time over seven days. Adding agent tracking alone requires no republishing.

- Connect existing log delivery or confirm setup with a separate private bucket in the same account and region. The plugin checks the bucket ACL. Verify that the bucket policy also blocks public access. COS bucket names include the APPID.
- Publishing credentials need permission to inspect logging, read the destination ACL, list logs and download them. New delivery also requires reading the source ACL, configuring logging and authorizing delivery. See [OSS logging](https://help.aliyun.com/zh/oss/user-guide/logging) and [COS logging and CLS authorization](https://cloud.tencent.com/document/product/436/17054).
- Open the share panel or Share Stats to sync. Page details show counts and the last request per recognized User-Agent. Counts cover successful GET requests (200) to page objects over seven UTC calendar days. Only recognized AI agents and crawlers count. Generic HTTP clients are excluded. Labels can be spoofed. Logs can lag, miss cache hits and overlap with browser views.

**First-time OSS setup** — Open the publishing bucket in the OSS console under **Log management → Logging**. Choose a separate private bucket and authorize the default logging role. New rules use `AliyunOSSLoggingDefaultRole`. The plugin cannot create the role. If you saved a rule in the console, recheck and connect to existing logs. SLS real-time queries are unnecessary.

If a check fails, use **Copy diagnostics** for the step, operation and available HTTP status, error code, EC and RequestId. This excludes credentials, URLs and raw logs. If no sample was tested, refresh Share Stats after delivery to verify download and parsing.

Each sync downloads up to 64 new files and 32 MiB. Individual files are limited to 16 MiB before and after decompression. Refresh Share Stats to continue a partial import. Only summaries and a file index are cached locally. No logs go to Link Trace analytics.

**Logging covers the entire publishing bucket.** Cloud logs can include IPs and query parameters. Storage, requests and traffic may incur charges. Turning off visit statistics pauses local log sync and keeps the connection. Turning off agent visits disconnects and clears the local cache. Set retention and disable log delivery separately in the cloud console.

## Which formatting carries over?

Readers can jump between headings, expand callouts, zoom into pictures and copy highlighted code. Link Trace supports [Image Cluster](https://github.com/tcyeee/obsidian-image-cluster) galleries and [Bases](https://help.obsidian.md/bases) tables and cards. Enable [Dataview](https://github.com/blacksmithgu/obsidian-dataview) to export static query results. Otherwise readers may see the query itself.

For custom styles, enable a snippet under **Appearance → CSS snippets** and add a note property such as `cssclasses: [report, wide]`. Both ZIPs and online pages expose matching rules and variables. Declarations containing `url()` are skipped. [Custom styles, link length and timestamp prefixes](docs/publishing.md#bring-your-own-styles)

[MIT license](LICENSE) · © 2026 tcyeee
