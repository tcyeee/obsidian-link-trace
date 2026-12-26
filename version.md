# 0.2.5

- Review up to 90 days of visit history in Share Stats. The share panel now shows a seven-day trend and recent visitor groups. Choose **Show all stats** to explore returning visits and expand the visit history.
- **Record full IP addresses and visit details** is off by default and requires [server support](https://github.com/tcyeee/obsidian-link-trace/blob/0.2.5/server/analytics/README.md#启用完整-ip-和省份). Republish existing pages after turning it on or off. Pages with detailed tracking display a notice to visitors.
- Find and take down shared pages under **Share Stats → Orphaned pages** even after deleting the local note or removing its share properties.
- Stop sharing after changing your custom domain if the storage bucket and path are unchanged. For older links, Link Trace may ask you to confirm the deletion target.

# 0.2.4

- Analytics now switches to `stats.tcyeee.top` when `stats.viii.me` is unreachable. The plugin retries the primary domain after five minutes. **Republish existing pages once** to enable automatic switching for visitors.
- Access log sync now downloads a fresh copy of a log file if its cached data is invalid, keeping other cached files intact.
- Block the bundled Aliyun OSS SDK from accessing the local filesystem. Uploads continue to use in-memory data.

# 0.2.3

- **Upgrading with access logs connected?** Agent visits now require **Enable visit statistics** under **Share Analytics**. Turning visit statistics off pauses local log sync but keeps your connection and cloud delivery rule. Republish existing pages to add or remove the browser tracker.
- See request counts and last visit times for recognized AI agents and crawlers over the last seven UTC calendar days. Reports now exclude generic HTTP clients such as curl and show a per-agent breakdown in page details.
- Fix setup for Aliyun OSS buckets with empty logging rules and recognize log files without random suffixes. OSS and COS setup now shows which connection check failed and how to resolve it.
- The English and Chinese READMEs now illustrate how to track shared links and interpret visit and agent reports.

# 0.2.2

- Connect Aliyun OSS or Tencent COS access logs to see seven days of requests from recognized AI agents, crawlers and HTTP tools in the share panel and Share Stats. This optional feature processes logs locally and works independently of browser analytics.
- The English and Chinese READMEs now illustrate offline ZIP export and explain when to share a short link.

# 0.2.1

- Fix exports that could use the wrong embedded Base when multiple folders contain a `.base` file with the same name. Linked note selection now uses the same Base as the exported page.
- Show an error notice when republishing fails from the share panel or analytics prompt.
- Limit local Better Link Display tile icons to verified PNGs from the plugin's cache and remove local icon paths from exported tiles.
- Require in-memory data for Aliyun OSS uploads and update dependencies to address security advisories.

# 0.2.0

**Upgrading from GoatCounter?** Republish existing pages to replace or remove the old tracker. Historical counts do not transfer. If you used the default service, Link Trace switches to built-in analytics. Analytics stays off if you had disabled it and turns off if you used a custom endpoint. [Migration guide](https://github.com/tcyeee/obsidian-link-trace/blob/0.2.0/docs/publishing.md#upgrading-from-goatcounter)

- See views, estimated visitors and recent visits in the redesigned share panel. Built-in analytics is optional and off by default for new users. (#18, #21, #22, #24)
- Compare active reading time, reading progress and how often readers reach the end of a page. (#23)
- Republish a page directly from the analytics migration prompt. (#25)
- Preserve note-specific CSS in published pages and ZIP exports, and keep Better Link Display icons at their intended size. (#17, #20)
- Keep the note's publication status accurate when reopening the share panel. (#19)

# 0.1.28

- fix(render): keep nested task lists below their parent labels (4fb1dfe)

# 0.1.27

- fix: prevent task-list items from wrapping to a new line (#16) (cb4849c)
- fix: avoid misused-promise in route button click handler (#15) (65bf505)

# 0.1.26

- fix: force HTTPS for OSS uploads; polish footer styling and link (#14) (d1fa378)

# 0.1.25

- feat: migrate settings tab to declarative getSettingDefinitions() API, bump minAppVersion to 1.13.0 (f89d905)

# 0.1.24

- fix: bump qs to patch advisories and drop unnecessary type assertions (bb577d8)

# 0.1.23

- feat: support video thumbnails in image-cluster galleries + lightbox (#8) (29b469a)
- fix: avoid unsafe innerHTML assignment for video play badge icon (61bb2e9)

# 0.1.22

- feat: durable publish ledger to recover "ghost pages" (#7) (d67de11)
- feat: render Dataview query blocks as static content in exported HTML (cacfef3)
- feat: render inline ```base code blocks on exported pages (#5) (df4dd80)
- feat: add hover "stop sharing" action to the currently-sharing list (#3) (8d6ee47)
- fix: use toast notices for stats actions (#6) (4e394a2)
- fix: drop undefined query keys in OSS listObjects to fix V4 signature error (#4) (0fc67a0)
- fix: lint pass — type catch variable, fix floating promises, pin urllib (badde05)

# 0.1.21

- feat: allow zooming and swiping between images on exported pages (0141f4e)
- fix: address lightbox correctness issues found in code review (8178df2)

# 0.1.20

- fix: never auto-publish a never-shared sub-note from the update button (50ce956)
