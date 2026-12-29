# Link Trace

Has anyone opened the itinerary link in the group chat since you changed the meeting time?

Enable visit statistics to see the time and reading progress of the five latest visits to that link in Obsidian.

![The Alpine Loop camping itinerary and its share panel. The last visit was 3 minutes ago, with 128 views and 86 estimated visitors over 14 days.](docs/images/link-trace.png)

*Sample data for The Alpine Loop. The share panel shows the last visit, daily views and estimated visitors over 14 days.*

**Obsidian 1.13.0+ · Desktop only** · [简体中文](README.zh.md)

## How do I share a link that records visits?

1. **Install Link Trace.** Open **Settings → Community plugins → Browse**, search for [Link Trace](https://obsidian.md/plugins?id=link-trace), then install and enable it. Switch languages under **Settings → Link Trace → 语言 / Language**.
2. **Set up hosting.** Under **Settings → Link Trace → Publish route**, choose Aliyun OSS or Tencent COS. Use a bucket with public reads and private writes. Enter the region, bucket name (including the APPID for COS), credentials and upload prefix. Set a custom domain and check the URL preview. The provider’s default domain may trigger a download. [Hosting guide](docs/publishing.md)
3. **Turn on tracking before you publish.** Go to **Settings → Link Trace → Share Analytics → Enable visit statistics**. Tracking is off by default and requires no bucket logs. The setting affects future uploads. **Re-publish existing pages** to add or remove the tracker.
4. **Send the itinerary.** Open *Lighthouse walk*. Click the status bar’s **Share note** icon → **Publish Note**. Check the text, attachments and selected sub-pages (up to 50), then click **Confirm Publish**. When the icon turns green, paste the copied short link into the group chat. Friends can open it in a browser.

**Anyone with the link can open the page.** Check pictures, embeds and query results for private information. Tell friends the page records visits. Keep the plugin’s `data.json` private because it holds your cloud credentials.

<details>
<summary>Manual installation</summary>

Download `main.js`, `manifest.json` and `styles.css` from the same [GitHub release](https://github.com/tcyeee/obsidian-link-trace/releases/latest). Put all three in `.obsidian/plugins/link-trace/` inside your vault, restart Obsidian and enable the plugin.

</details>

## Where do I check the link after an update?

At 16:00 on June 14, you change the meeting time to **17:30**. Click the share icon and choose **Re-publish**. Keep the same address so friends can use the original link and you can follow its history. You can also copy or open the link from the panel.

- **Still in the note?** Click the share icon again for today’s views, a seven-day trend and up to three recent visitor groups. Choose **Show all stats** to see reading metrics, visitor groups and visits for **7, 14 or 30 days**.
- **Looking for a link you shared earlier?** Click the bar chart in the left ribbon or choose **… → Share Stats** in the share panel, or run **Open share stats page**. Sort by **Last visit** and find the title or short path. Click **empty space on the card** for page details (**7, 30 or 90 days**). The title opens the original note. The short link opens the web page.

The share panel initially shows the **five latest visits** in the selected range. Expand or collapse the history independently. Days use UTC and timestamps use local time. Groups use a per-page browser ID when available. Dashed icons indicate inferred matches by IP and device type. Neither method identifies a person. Ungrouped visits remain in the history. In page details, the history covers up to 90 days independently of the trend range.

![Illustrated share panel. Daily views for June 8–14 are 1, 0, 1, 2, 1, 4 and 3. That’s 12 views and 8 estimated visitors. Active time averages 42 seconds across 10 samples. Six of eight progress samples reached the end. The latest visit was on a phone at 16:42.](docs/images/report-en.png)

*Expanded share panel for Lighthouse walk with sample data, added bar values and column labels. Visit times are local.*

“Published 2026-06-14 16:00” at the bottom marks the latest update. By 16:45, the original link had recorded **two more visits, at 16:08 and 16:42**. The 15:36 visit and earlier days still appear in its history. Link Trace can’t identify your friends or confirm they read the new time.

## Should I send a reminder?

- **Which day was busiest?** Hover over a bar to see its UTC date and view count. June 13 peaked at 4 views. The page had **12 views in 7 days** and **18 overall**. Publishing to the same address from the same vault keeps the count.
- **Do 12 views mean 12 people?** Link Trace estimates **8 visitors** by counting distinct browser IDs for this page over the selected period. Repeat visits, refreshes, your own checks and bots that run scripts can all add views. Script blockers can hide visits.
- **Did the meeting time come into view?** The furthest point visible during the 16:08 computer visit was **42%** down the page. The phone visit at 16:42 reached the end. The 10 visits with timing data averaged **42 seconds** of active time. Timing pauses in the background or after 30 seconds of inactivity. Of 8 visits with progress data, 6 reached the end (**75%**). Jumping to the bottom or fitting the whole note on one screen counts too.

If the meeting time is buried at the end, move **Meet at Sail Pier at 17:30** to the top, re-publish and repeat the time in the chat. To know who’s coming, ask for replies.

### What about the trail map I shared separately?

**Share Stats** shows how many pages are live and their combined views. When counts are available, sort by **Most views** or **Last visit**, or filter by **No visits**. If *Trail map* appears there, check which link you sent before sharing it again. Filtering leaves the totals unchanged.

**0** means a registered page has no recorded views. **—** means the figure is unavailable. Refresh a newly published page’s stats or re-publish an older page when prompted. A page can have lifetime views with no visits in the past 90 days.

## Agent visits (optional)

With visit statistics enabled, you can connect OSS or COS logs to see **agent visit counts and last visit times** at the bottom of each report. Adding this option requires no republishing.

| Agent or crawler | Visits in 7 days | Last visit |
| --- | ---: | --- |
| ChatGPT-User | 2 | June 14, 16:25 |
| Googlebot | 1 | June 13, 12:18 |

*Sample data for Lighthouse walk. Agent visits can overlap with browser views, so keep the counts separate.*

1. Go to **Settings → Link Trace → Share Analytics → Track agent visits → Check and connect**. Connect an existing private log bucket without changing delivery rules. For new delivery, use a separate private bucket in the same account and region, check its policy and confirm. For COS, authorize CLS delivery in the Tencent Cloud console first.
2. Open the share panel or Share Stats to sync. Click empty space on the itinerary card to see the breakdown by agent.

Counts cover page GET requests that match the current publishing address and returned 200 over the last **7 UTC calendar days**. Only recognized AI agents and crawlers count. Generic HTTP clients, images, HEAD requests and failures are excluded. Delivery can lag and cache hits may bypass storage. User-Agent labels can be spoofed and can’t prove a model read the itinerary.

**Logging covers the entire publishing bucket.** Logs can contain IPs, paths and query parameters. Storage, requests and traffic may incur charges. Link Trace processes logs locally, caches only summaries and a file index, and sends no logs to its analytics service. Turning off visit statistics pauses local log sync and keeps the connection. Turning off agent visits disconnects and clears the local cache. Manage retention and stop delivery separately in the cloud console.

<details>
<summary>Log permissions and partial imports</summary>

**First-time OSS setup** — Open the publishing bucket in the OSS console under **Log management → Logging**. Choose a separate private bucket and authorize the default logging role. New rules use `AliyunOSSLoggingDefaultRole`. The plugin cannot create the role. If you saved a rule in the console, recheck and connect to existing logs. SLS real-time queries are unnecessary.

If a check fails, use **Copy diagnostics** for the step, operation and available HTTP status, error code, EC and RequestId. This excludes credentials, URLs and raw logs. If no sample was tested, refresh Share Stats after delivery to verify download and parsing.

Publishing credentials need permission to inspect logging, read the destination ACL, list logs and download them. New delivery to `link-trace/source-bucket/` also requires reading the source ACL, configuring logging and authorizing delivery. The plugin checks ACLs. Check the bucket policy separately for public access. [OSS logging](https://help.aliyun.com/zh/oss/user-guide/logging) · [COS logging and CLS authorization](https://cloud.tencent.com/document/product/436/17054)

Each sync downloads up to 64 new files totaling at most 32 MiB. Each file must fit within 16 MiB both before and after decompression. Refresh Share Stats to continue a partial import. Check permissions, file sizes and formats if gaps persist.

</details>

## What does browser tracking store?

- **The browser** reports visits to the [Link Trace analytics service](server/analytics/README.md) at `stats.viii.me`, with `stats.tcyeee.top` as a fallback if the connection fails. Re-publish existing pages to enable automatic switching. Each page uses a separate random ID in local storage. New IDs expire after 90 days. Switching devices or clearing storage can count someone twice. People sharing a browser may count as one. Blocking local storage still allows views and reading activity to be recorded.
- **The service** keeps lifetime views, up to 90 UTC days of trends and reading data, and recent visit times. The service does not collect titles, note contents or full URLs. Network requests still transmit IPs and proxies may log them.
- **Full IP addresses and visit details** are included when you enable visit statistics. Republish existing pages to apply the change. If the [service lacks support](server/analytics/README.md#启用完整-ip-和省份), the plugin warns you and falls back to basic analytics without storing raw IPs or User-Agent strings. Pages that collect details display a notice. For up to 90 UTC days the service keeps each visit’s IP, province, browser information, preferred language, viewport size, UTC offset and page-specific visitor hash. Publishers can see IPs and provinces in the share panel and page details. IP locations are estimates. Missing historical data can’t be recovered.
- Link Trace **registers your vault** when you first publish with tracking on. If registration fails, affected pages go live without tracking. Re-publish later to retry. The vault credential lives in Obsidian SecretStorage and can’t be recovered if lost. Reading metrics require service support at publication and samples from the page. Missing data can’t be backfilled. GoatCounter history doesn’t transfer. [Upgrade and retention guide](docs/publishing.md#what-analytics-stores)

**After the walk**, choose **Stop sharing** in the share panel and check which sub-pages to take down too. Deleting a note or its share properties leaves the page online. You can still review the link and take it down under **Share stats → Orphaned pages**. Taking it down leaves historical counts and saved copies intact.

## No signal on the trail?

![Offline export example. The Lighthouse walk Markdown note becomes a browser page with the lighthouse picture, bold meeting times and highlighted camera reminder.](docs/images/offline-en.png)

Choose **Export as ZIP** from the status bar’s share menu or the command palette. Send the entire ZIP. Friends can extract it and open the top-level `.html` file (`ufl.html` above) in a browser. **ZIPs need no hosting, contain no visit tracker and won’t pick up later edits.** Remote images and KaTeX math loaded from jsDelivr may need internet access.

To include `[[Trail map]]`, set **Settings → Link Trace → Export depth** to **Level 2** for directly linked notes. Level 1 exports only the current note by default. Level 3 follows links one step further. Check the extracted files before sending. ZIPs include linked notes automatically at the chosen depth, including matches from embedded Bases.

Page filenames are random. For a single page, you can rename the file to `index.html`. Leave the image folder’s name and location intact. Keep all filenames in multi-page exports so links still work.

### Which formatting carries over?

Readers can jump between headings, collapse callouts, zoom into pictures and copy highlighted code. Link Trace supports [Image Cluster](https://github.com/tcyeee/obsidian-image-cluster) galleries and [Bases](https://help.obsidian.md/bases) tables and cards. Enable [Dataview](https://github.com/blacksmithgu/obsidian-dataview) to export static query results. Otherwise readers may see the query itself.

Enable a snippet under **Appearance → CSS snippets** and add a note property such as `cssclasses: [report, wide]`. Both web pages and ZIPs expose matching rules and variables. Declarations containing `url()` are skipped. [Custom styles, link length and timestamp prefixes](docs/publishing.md#bring-your-own-styles)

[Publishing steps](docs/images/publish.png) (illustration with sample data) · [MIT license](LICENSE) · © 2026 tcyeee
