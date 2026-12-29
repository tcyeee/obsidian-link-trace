# Publishing with Link Trace

Use **Export as ZIP** to send a local copy without configuring storage. To publish a web link, open **Settings → Link Trace → Publish route**.

## Set up your domain

Use a bucket configured for public reads and private writes. Configure a custom domain that serves the HTML page in the browser. The provider's default domain may trigger a file download.

| Provider | Bucket settings | Credentials |
| --- | --- | --- |
| Aliyun OSS | Region and bucket name | Access key ID and access key secret |
| Tencent COS | Region and bucket name including APPID | SecretId and SecretKey |

Set the upload prefix and custom domain, then check the URL preview. Treat uploaded content as public, including images, embedded content and pages reachable through links.

## Publish and update

Click the status bar share icon and choose **Publish Note**. Check the pages you want to include and confirm. Link Trace copies the URL to your clipboard.

The status icon turns green after publication and changes when an update is due. Open the panel to copy the link again, open the page, export a ZIP or **Stop sharing**. You can also remove linked pages when you stop sharing.

## Bring your own styles

Enable a CSS snippet under **Appearance → CSS snippets**, then add the relevant class names to your note's properties.

```yaml
---
cssclasses: [report, wide]
---
```

Link Trace includes matching rules and referenced variables in both web pages and ZIPs. The legacy `cssclass` property also works. Readers can inspect the exported CSS. Rules that rely on the editor or theme may look different, and declarations containing `url()` are skipped. Re-publish after changing your styles.

You can also set the random link length to 2–6 characters and strip timestamp prefixes from exported titles created with Unique note creator.

## What analytics stores

With analytics enabled, Link Trace registers the vault with the [analytics service](https://github.com/tcyeee/obsidian-link-trace/blob/main/server/analytics/README.md) at `stats.viii.me` or its backup `stats.tcyeee.top`. The credential lives in Obsidian SecretStorage. Lost credentials cannot be recovered.

- **Visitor estimates** use a random ID in browser local storage, separate for each page. New IDs expire after 90 days. The service keeps a page-specific hash and last visit day. Clearing storage or changing devices can count someone twice. Blocking local storage still allows views and reading activity to be recorded.
- **Reading activity** includes daily totals, visit times, active duration, maximum progress, device category and province when available. The service keeps up to 90 UTC days of detail and retains lifetime view counts. The service does not collect note titles, note contents or full page URLs.
- **Full IP addresses and visit details** are included with visit statistics. Republish existing pages to apply the change. Without [server support](../server/analytics/README.md#启用完整-ip-和省份), the plugin warns you and uses basic analytics without storing raw IP addresses. Pages that collect details display a notice. Full IP, opening time, browser information, preferred language, viewport dimensions, UTC offset and the page-specific visitor hash are kept with the visit for up to 90 UTC days. Publishers can view IPs and provinces, including older visits in page details. The service cannot recover deleted history.
- **Controls** — Turn off statistics and re-publish existing pages to remove their trackers. Taking a page down does not erase historical counts. Older visits cannot be backfilled with new reading metrics.

### Automatic failover

Both domains use the same database. The plugin prefers `stats.viii.me`. After switching to `stats.tcyeee.top`, it tries the primary again on the next request after five minutes, or sooner if the backup fails. The vault credential and page IDs stay the same.

Re-publish existing pages once to install the two-domain tracker. Each page load starts on the primary and retries a failed connection on the other domain. The tracker keeps the same visitor ID and reuses the visit ID for reading-enabled pages. Cross-origin reports use `no-cors`, so the browser cannot detect HTTP errors in opaque responses.

### Upgrading from GoatCounter

Link Trace no longer uses GoatCounter. If you used the default service, the plugin switches to built-in analytics on upgrade. Disabled analytics stays off. If you used a custom endpoint, analytics turns off so you can decide whether to use the built-in service.

**Re-publish existing pages** to replace or remove the old script. Updating the plugin leaves published HTML unchanged. Historical counts do not transfer.
