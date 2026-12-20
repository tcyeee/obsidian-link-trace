# Link Trace

Share an Obsidian note as a web page anyone can open. Send a ZIP straight from your vault, or publish a short link on your own domain and see how far readers get.

![A published trip guide with a clickable outline, an illustration and links to two notes. The author’s share panel shows a 14-day view chart.](https://raw.githubusercontent.com/tcyeee/obsidian-link-trace/main/docs/images/link-trace.png)

**Obsidian desktop 1.13.0+** · English and Chinese · [中文说明](https://github.com/tcyeee/obsidian-link-trace/blob/main/README.zh.md)

## Try it with one note

1. In **Settings → Community plugins → Browse**, search for **Link Trace**. Install and enable it.
2. Open a note and click the **share icon** in the status bar.
3. Choose **Export as ZIP**, unzip the file and open the generated `.html` page in a browser.

No hosting account required. The ZIP includes styles and local images, with no visit tracker. Pages with math load KaTeX from jsDelivr and may need an internet connection.

## Share a guide, a handout or a whole trip

Send friends the itinerary above. They can follow links to the trail map and packing list without installing Obsidian or opening your vault.

- **Choose what travels together.** Use **Export depth** to include just one note, its direct links or one more level of linked notes.
- **Make long notes easy to navigate.** Readers can jump between headings, expand callouts, zoom into galleries and copy code. The outline folds away on small screens.
- **Keep the results of your work.** Share math, highlighted code and snapshots of Dataview queries and Bases tables or cards. Readers don't need your plugins.

![From the share menu to a published guide. Choose a format, select the linked notes and expand the visit chart to see reading activity.](https://raw.githubusercontent.com/tcyeee/obsidian-link-trace/main/docs/images/publish.png)

*Example notes and simulated visit data. The statistics panel is visible to the author.*

## Keep the same link after edits

Choose **Aliyun OSS** or **Tencent COS** under **Settings → Link Trace → Publish route**. Online publishing requires your own storage bucket and custom domain. [Set up hosting and custom styles](https://github.com/tcyeee/obsidian-link-trace/blob/main/docs/publishing.md)

Click **Publish Note**, check the linked pages and confirm. Link Trace copies the URL to your clipboard. **Anyone with the link can open the page**, so review the content and attachments first.

Change of plans? Edit the itinerary in Obsidian. The status icon flags the change so you can **re-publish at the same URL**. Use **Stop sharing** to take the page down.

## Did anyone open it?

Turn on **Settings → Link Trace → Share Analytics → Enable visit statistics**, then publish or re-publish. Analytics is **off by default**.

- **At a glance** — See the last visit, daily views and estimated visitors for the past 14 days. Hover over a bar to inspect a day.
- **See more** — Switch between 7, 14 and 30 days. Compare average active reading time with the share of visits that reached the end. Check the five latest visits for time, device, available region and reading progress.
- **Share Stats** — Click the bar-chart icon in the ribbon to sort pages by last visit, find pages with no visits or open an individual report.

Views include refreshes and your own visits. Reading time pauses in the background or after 30 seconds of inactivity. Reaching the end means the bottom of the page appeared on screen. It cannot confirm that a particular person read your note.

## Agent requests

Open **Settings → Link Trace → Publish Route → Agent requests → Check and connect**. This optional feature works independently of browser analytics. Existing links work without republishing.

- Connect existing log delivery or confirm setup with a separate private bucket in the same account and region. The plugin checks the bucket ACL. Verify that the bucket policy also blocks public access. COS bucket names include the APPID.
- Publishing credentials need permission to inspect logging, read the destination ACL, list logs and download them. New delivery also requires reading the source ACL, configuring logging and authorizing delivery. See [OSS logging](https://help.aliyun.com/zh/oss/user-guide/logging) and [COS logging and CLS authorization](https://cloud.tencent.com/document/product/436/17054).
- Open the share panel or Share Stats to sync. Page details show counts and the last request per recognized User-Agent. Counts cover successful GET requests (200) to page objects over seven UTC calendar days. Recognized clients include AI agents, crawlers and HTTP tools. Labels can be spoofed. Logs can lag, miss cache hits and overlap with browser views.

Each sync downloads up to 64 new files and 32 MiB. Individual files are limited to 16 MiB before and after decompression. Refresh Share Stats to continue a partial import. Only summaries and a file index are cached locally. No logs go to Link Trace analytics.

**Logging covers the entire publishing bucket.** Cloud logs can include IPs and query parameters. Storage, requests and traffic may incur charges. Disconnecting clears the local cache. Set retention and disable log delivery separately in the cloud console.

## Privacy

When enabled, published pages send visits to the [Link Trace analytics service](https://github.com/tcyeee/obsidian-link-trace/blob/main/server/analytics/README.md) at `stats.viii.me`. A random ID in browser local storage estimates visitors separately per page for 30 days. The service keeps lifetime view counts and up to 30 days of visit details. It does not store raw IP addresses, page titles, note contents or full URLs.

Turn off analytics and **re-publish existing pages** to remove their trackers. [Data retention, credentials and upgrading from GoatCounter](https://github.com/tcyeee/obsidian-link-trace/blob/main/docs/publishing.md#what-analytics-stores)

[MIT license](https://github.com/tcyeee/obsidian-link-trace/blob/main/LICENSE)
