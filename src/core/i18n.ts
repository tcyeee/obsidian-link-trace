export type Language = "zh" | "en";

type Translations = Record<string, string>;

const zh: Translations = {
	"settings.language": "语言 / Language",

	"settings.general.heading": "通用",
	"settings.analytics.heading": "分享统计",
	"settings.analytics.enabled": "启用访问统计",
	"settings.analytics.description": "统计在线分享页面的访问量和最近访问时间。更改后需重新发布已有页面。本地 ZIP 不含统计。",
	"settings.analytics.legacy": "当前沿用旧版统计。关闭后再开启将使用内置统计，需重新发布已有页面。历史数据不会自动迁移。",
	"stats.registrationFailed": "访问统计暂时不可用，将继续发布。请稍后重新发布以启用统计。",
	"stats.noData": "部分页面暂无统计，请稍后刷新或重新发布旧页面。",
	"settings.export.heading": "导出设置",
	"settings.oss.hint": "使用提示",
	"settings.oss.callout.item1": "请确保 OSS Bucket 权限为「公共读」",
	"settings.oss.callout.item2": "OSS 必须配置域名，否则链接打开只会触发下载",

	"settings.exportLevel.name": "导出层级",
	"settings.exportLevel.option.1": "一级（仅当前笔记）",
	"settings.exportLevel.option.2": "二级（含直接子页面）",
	"settings.exportLevel.option.3": "三级（含子页面的子页面）",
	"settings.stripUniquePrefix.name": "兼容 Unique 笔记前缀",
	"settings.stripUniquePrefix.desc": "读取核心插件「唯一笔记创建器」的格式，导出时从 HTML 标题中去掉对应的时间戳前缀（如 202606281230- 我的笔记 → 我的笔记）",
	"settings.pageLinkLength.name": "页面名称长度",


	"settings.ossRegion.name": "Region",
	"settings.ossBucket.name": "Bucket",
	"settings.ossKeyId.name": "Access key ID",
	"settings.ossKeySecret.name": "Access key secret",
	"settings.ossPrefix.name": "上传前缀路径",
	"settings.ossDomain.name": "自定义域名",
	"settings.urlPreview.label": "预览：",

	"settings.route.heading": "发布路线配置",
	"settings.route.name": "发布路线",
	"settings.cos.hint": "使用提示",
	"settings.cos.callout.item1": "请确保 COS 存储桶访问权限为「公有读私有写」",
	"settings.cos.callout.item2": "COS 必须配置自定义域名，否则链接打开只会触发下载",
	"settings.cosRegion.name": "Region",
	"settings.cosBucket.name": "Bucket",
	"settings.cosSecretId.name": "SecretId",
	"settings.cosSecretKey.name": "SecretKey",
	"settings.cosPrefix.name": "上传前缀路径",
	"settings.cosDomain.name": "自定义域名",

	"modal.views.loading": "浏览 …",
	"modal.views.value": "👁 {count}",
	"modal.views.fail": "👁 —",

	"stats.title": "分享统计",
	"stats.ribbon": "分享统计",
	"stats.command": "打开分享统计页",
	"stats.refresh": "刷新",
	"stats.card.pages": "正在分享",
	"stats.card.views": "总浏览量",
	"stats.card.unit.views": "次",
	"stats.viewsCount": "{count} 次浏览",
	"stats.views.unknown": "—",
	"stats.list.title": "正在分享的笔记",
	"stats.list.count": "共 {count} 条内容",
	"stats.list.unpublished.title": "已下架",
	"stats.unpublished.republish": "重新上架",
	"stats.unpublished.hide": "隐藏记录",
	"stats.unpublished.collapse": "收起",
	"stats.unpublished.expand": "展开",
	"stats.unpublished.loadMore": "加载更多（还有 {count} 条）",
	"stats.empty": "还没有已发布的分享页",
	"stats.notConfigured": "未启用访问统计，仅列出已发布页面",
	"stats.fetchFailed": "访问数据读取失败，仅列出已发布页面",
	"stats.openNote": "打开笔记",
	"stats.openLink": "打开分享页",
	"stats.openDetail": "查看详细统计",
	"stats.detail.totalViews": "总浏览量",
	"stats.detail.published": "发布于 {time}",
	"stats.detail.trend": "近 30 天趋势",
	"stats.detail.noTrend": "近 30 天暂无访问",
	"stats.detail.referrers": "来源",
	"stats.detail.browsers": "浏览器",
	"stats.detail.systems": "操作系统",
	"stats.detail.locations": "国家／地区",
	"stats.detail.languages": "语言",
	"stats.detail.sizes": "屏幕尺寸",
	"stats.detail.size.phone": "手机",
	"stats.detail.size.tablet": "平板／大屏手机",
	"stats.detail.size.desktop": "电脑显示器",
	"stats.detail.size.desktophd": "高清以上显示器",
	"stats.detail.noData": "暂无数据",
	"stats.detail.unknownName": "（未知）",
	"stats.detail.directReferrer": "直接访问",

	"cmd.exportLocal": "导出为 ZIP",
	"cmd.exportOss": "导出到 OSS",

	"statusbar.shareNote": "分享笔记",
	"statusbar.published": "已发布 — 点击管理",
	"statusbar.stale": "内容或样式有更新 — 点击管理",
	"statusbar.detached": "发布记录丢失 — 打开分享统计页恢复",

	"stats.orphan.title": "异常页面",
	"stats.orphan.hint": "这些页面仍在线上，但笔记里的发布信息已丢失（可能因撤销操作、同步冲突或删除笔记）。「恢复」会把发布属性写回笔记；「下架」会从线上删除该页面。",
	"stats.orphan.badge.detached": "属性丢失",
	"stats.orphan.badge.missing": "笔记已删除",
	"stats.orphan.recover": "恢复发布属性",
	"stats.orphan.takedown": "下架（从线上删除）",
	"orphan.recover.done": "已恢复发布属性",
	"orphan.recover.missing": "笔记不存在，无法恢复；可改用「下架」",
	"orphan.takedown.done": "页面已下架",

	"toast.uploading": "上传中...",
	"toast.progress.rendering": "正在渲染页面...",
	"toast.progress.subPage": "上传关联页 {done}/{total}...",
	"toast.progress.mainPage": "上传主页面...",
	"toast.progress.deleteSub": "删除关联页 {done}/{total}...",
	"toast.progress.deleteMain": "删除主页面...",
	"toast.uploadSuccess": "上传成功",
	"toast.exporting": "导出中...",
	"toast.exportSuccess": "已下载 ZIP",
	"toast.stopping": "停止分享中...",
	"toast.stopped": "已停止分享",
	"toast.stoppedWithWarn": "已停止分享，但部分二级笔记未删除：{names}",
	"toast.publishSuccess": "发布成功，链接已复制到剪贴板",
	"toast.updateSuccess": "更新成功",
	"toast.republishSuccess": "重新上架成功",
	"toast.publishFailed": "发布失败：{error}",
	"toast.exportFailed": "导出失败：{error}",
	"toast.stopFailed": "停止分享失败：{error}",

	"menu.publish": "发布笔记",
	"menu.exportLocal": "导出为 ZIP",
	"menu.openLink": "打开链接",
	"menu.update": "内容更新",
	"menu.unpublish": "停止分享",

	"notice.onlyMarkdown.share": "只能分享 Markdown 笔记",
	"notice.onlyMarkdown.publish": "只能发布 Markdown 笔记",
	"notice.noRoute": "请先在插件设置中选择发布路线（阿里云 OSS 或 腾讯云 COS）",
	"notice.routeNotConfigured": "请先在插件设置中填写所选发布路线的配置信息",

	"modal.publish.title": "发布笔记",
	"modal.unpublish.title": "停止分享",
	"modal.mainNote": "主笔记",
	"modal.mainNote.stopping": "主笔记（将被停止分享）",
	"modal.subNotes.publish": "关联的子页面 ({count})",
	"modal.subNotes.unpublish": "关联的子页面（可勾选一并停止）",
	"modal.badge.hasLink": "已有链接",
	"modal.badge.willUpload": "将被上传",
	"modal.check.notShared": "未分享，无需停止",
	"modal.subNotes.truncated": "子页面过多，仅显示前 {max} 个",
	"modal.subNotes.overLimit": "已选 {count} 个子页面，超过上限 {max}，请取消勾选部分页面后再发布",
	"modal.btn.cancel": "取消",
	"modal.btn.confirmPublish": "确认发布",
	"modal.btn.confirmUnpublish": "确认停止分享",

	"popover.title": "已发布到网络",
	"popover.published": "发布于 {time}",
	"popover.badge.fresh": "已是最新",
	"popover.badge.stale": "待更新",
	"popover.hint.stale": "内容或样式已修改，建议重新发布",
	"popover.btn.update": "重新发布",
	"popover.copied": "链接已复制",
	"popover.copy": "复制链接",
	"popover.unpublished.title": "尚未发布",
	"popover.unpublished.subline": "发布后可获得分享链接",
	"popover.unpublished.notConfigured": "发布前需先配置存储路线",
	"popover.unpublished.goSettings": "前往设置",
	"popover.stats.views": "阅读量",
	"popover.stats.refresh": "刷新阅读量",
	"popover.stats.noTrend": "近 14 天暂无访问",
	"popover.stats.expand": "展开",
	"popover.stats.collapse": "收起",
	"popover.stats.recentVisits": "最近访问",
	"popover.stats.recentVisitsNotConfigured": "旧版统计未启用最近访问记录",
	"popover.stats.recentVisitsUnavailable": "暂时无法读取访问记录",
	"popover.stats.recentVisitsEmpty": "暂无访问记录",
	"popover.stats.recentVisitsUnknownLocation": "未知地区",
	"popover.stats.recentVisitsUnknownOs": "未知系统",
	"popover.stats.recentVisitLine": "来自{location}的 {os} 用户访问",
};

const en: Translations = {
	"settings.language": "语言 / Language",

	"settings.general.heading": "General",
	"settings.analytics.heading": "Share Analytics",
	"settings.analytics.enabled": "Enable visit statistics",
	"settings.analytics.description": "Count visits and record recent visit times on shared pages. Republish existing pages after changing this setting. Local ZIPs contain no tracker.",
	"settings.analytics.legacy": "Legacy analytics is active. Turn it off and back on to use built-in analytics, then republish existing pages. History won’t transfer automatically.",
	"stats.registrationFailed": "Analytics is temporarily unavailable. Publishing will continue. Republish later to enable tracking.",
	"stats.noData": "Some statistics are unavailable. Refresh later or republish older pages.",
	"settings.export.heading": "Export Settings",
	"settings.oss.hint": "Usage tips",
	"settings.oss.callout.item1": "Ensure your OSS Bucket ACL is set to \"Public Read\"",
	"settings.oss.callout.item2": "OSS must have a custom domain configured; otherwise links will trigger a download instead of opening",

	"settings.exportLevel.name": "Export depth",
	"settings.exportLevel.option.1": "Level 1 (this note only)",
	"settings.exportLevel.option.2": "Level 2 (+ direct sub-pages)",
	"settings.exportLevel.option.3": "Level 3 (+ sub-pages of sub-pages)",
	"settings.stripUniquePrefix.name": "Unique-note prefix compatibility",
	"settings.stripUniquePrefix.desc": "Read the core \"Unique note creator\" format and strip its timestamp prefix from the exported HTML title (e.g. 202606281230-My Note → My Note)",
	"settings.pageLinkLength.name": "Page Name Length",


	"settings.ossRegion.name": "Region",
	"settings.ossBucket.name": "Bucket",
	"settings.ossKeyId.name": "Access key ID",
	"settings.ossKeySecret.name": "Access key secret",
	"settings.ossPrefix.name": "Upload Prefix",
	"settings.ossDomain.name": "Custom Domain",
	"settings.urlPreview.label": "Preview: ",

	"settings.route.heading": "Publish Route",
	"settings.route.name": "Publish route",
	"settings.cos.hint": "Usage tips",
	"settings.cos.callout.item1": "Ensure your COS bucket permission is \"Public Read / Private Write\"",
	"settings.cos.callout.item2": "COS must have a custom domain configured; otherwise links will trigger a download instead of opening",
	"settings.cosRegion.name": "Region",
	"settings.cosBucket.name": "Bucket",
	"settings.cosSecretId.name": "SecretId",
	"settings.cosSecretKey.name": "SecretKey",
	"settings.cosPrefix.name": "Upload Prefix",
	"settings.cosDomain.name": "Custom Domain",

	"modal.views.loading": "Views …",
	"modal.views.value": "👁 {count}",
	"modal.views.fail": "👁 —",

	"stats.title": "Share Stats",
	"stats.ribbon": "Share stats",
	"stats.command": "Open share stats page",
	"stats.refresh": "Refresh",
	"stats.card.pages": "Sharing",
	"stats.card.views": "Total views",
	"stats.card.unit.views": "",
	"stats.viewsCount": "{count} views",
	"stats.views.unknown": "—",
	"stats.list.title": "Currently sharing",
	"stats.list.count": "{count} total",
	"stats.list.unpublished.title": "Unpublished",
	"stats.unpublished.republish": "Republish",
	"stats.unpublished.hide": "Hide record",
	"stats.unpublished.collapse": "Collapse",
	"stats.unpublished.expand": "Expand",
	"stats.unpublished.loadMore": "Load more ({count} left)",
	"stats.empty": "No published share pages yet",
	"stats.notConfigured": "Analytics is off. Listing pages only.",
	"stats.fetchFailed": "Failed to read view data — listing pages only",
	"stats.openNote": "Open note",
	"stats.openLink": "Open share page",
	"stats.openDetail": "View detailed stats",
	"stats.detail.totalViews": "Total views",
	"stats.detail.published": "Published {time}",
	"stats.detail.trend": "Last 30 days",
	"stats.detail.noTrend": "No visits in the last 30 days",
	"stats.detail.referrers": "Referrers",
	"stats.detail.browsers": "Browsers",
	"stats.detail.systems": "Operating systems",
	"stats.detail.locations": "Countries / regions",
	"stats.detail.languages": "Languages",
	"stats.detail.sizes": "Screen sizes",
	"stats.detail.size.phone": "Phones",
	"stats.detail.size.tablet": "Tablets and large phones",
	"stats.detail.size.desktop": "Computer monitors",
	"stats.detail.size.desktophd": "Computer monitors larger than HD",
	"stats.detail.noData": "No data",
	"stats.detail.unknownName": "(unknown)",
	"stats.detail.directReferrer": "Direct",

	"cmd.exportLocal": "Export as ZIP",
	"cmd.exportOss": "Export to OSS",

	"statusbar.shareNote": "Share note",
	"statusbar.published": "Published — click to manage",
	"statusbar.stale": "Content or styles changed — click to manage",
	"statusbar.detached": "Publish record lost — open Share Stats to recover",

	"stats.orphan.title": "Orphaned pages",
	"stats.orphan.hint": "These pages are still online, but their note lost its publish info (an undo, a Sync conflict, or a deleted note). \"Recover\" writes the publish properties back to the note; \"Take down\" deletes the page online.",
	"stats.orphan.badge.detached": "Detached",
	"stats.orphan.badge.missing": "Note deleted",
	"stats.orphan.recover": "Restore publish properties",
	"stats.orphan.takedown": "Take down (delete online)",
	"orphan.recover.done": "Publish properties restored",
	"orphan.recover.missing": "Note not found — use \"Take down\" instead",
	"orphan.takedown.done": "Page taken down",

	"toast.uploading": "Uploading...",
	"toast.progress.rendering": "Rendering page...",
	"toast.progress.subPage": "Uploading linked page {done}/{total}...",
	"toast.progress.mainPage": "Uploading main page...",
	"toast.progress.deleteSub": "Deleting linked page {done}/{total}...",
	"toast.progress.deleteMain": "Deleting main page...",
	"toast.uploadSuccess": "Upload successful",
	"toast.exporting": "Exporting...",
	"toast.exportSuccess": "ZIP downloaded",
	"toast.stopping": "Stopping share...",
	"toast.stopped": "Sharing stopped",
	"toast.stoppedWithWarn": "Sharing stopped, but some sub-notes were not removed: {names}",
	"toast.publishSuccess": "Published, link copied to clipboard",
	"toast.updateSuccess": "Updated successfully",
	"toast.republishSuccess": "Republished successfully",
	"toast.publishFailed": "Publish failed: {error}",
	"toast.exportFailed": "Export failed: {error}",
	"toast.stopFailed": "Stop sharing failed: {error}",

	"menu.publish": "Publish Note",
	"menu.exportLocal": "Export as ZIP",
	"menu.openLink": "Open link",
	"menu.update": "Update content",
	"menu.unpublish": "Stop sharing",

	"notice.onlyMarkdown.share": "Only Markdown notes can be shared",
	"notice.onlyMarkdown.publish": "Only Markdown notes can be published",
	"notice.noRoute": "Please choose a publish route (Aliyun OSS or Tencent COS) in the plugin settings first",
	"notice.routeNotConfigured": "Please fill in the configuration for the selected publish route in the plugin settings first",

	"modal.publish.title": "Publish Note",
	"modal.unpublish.title": "Stop Sharing",
	"modal.mainNote": "Main Note",
	"modal.mainNote.stopping": "Main Note (sharing will be stopped)",
	"modal.subNotes.publish": "Linked sub-pages ({count})",
	"modal.subNotes.unpublish": "Linked sub-pages (optionally stop sharing)",
	"modal.badge.hasLink": "Has link",
	"modal.badge.willUpload": "Will be uploaded",
	"modal.check.notShared": "Not shared, nothing to stop",
	"modal.subNotes.truncated": "Too many sub-pages; showing the first {max}",
	"modal.subNotes.overLimit": "{count} sub-pages selected, over the limit of {max}. Uncheck some pages before publishing.",
	"modal.btn.cancel": "Cancel",
	"modal.btn.confirmPublish": "Confirm Publish",
	"modal.btn.confirmUnpublish": "Confirm Stop Sharing",

	"popover.title": "Published online",
	"popover.published": "Published {time}",
	"popover.badge.fresh": "Up to date",
	"popover.badge.stale": "Needs update",
	"popover.hint.stale": "Content or styles changed — re-publish recommended",
	"popover.btn.update": "Re-publish",
	"popover.copied": "Link copied",
	"popover.copy": "Copy link",
	"popover.unpublished.title": "Not published yet",
	"popover.unpublished.subline": "Publish to get a shareable link",
	"popover.unpublished.notConfigured": "Configure a publish route before publishing",
	"popover.unpublished.goSettings": "Go to settings",
	"popover.stats.views": "Views",
	"popover.stats.refresh": "Refresh views",
	"popover.stats.noTrend": "No visits in the last 14 days",
	"popover.stats.expand": "Expand",
	"popover.stats.collapse": "Collapse",
	"popover.stats.recentVisits": "Recent visits",
	"popover.stats.recentVisitsNotConfigured": "Recent visits are unavailable with your legacy settings.",
	"popover.stats.recentVisitsUnavailable": "Couldn't load recent visits",
	"popover.stats.recentVisitsEmpty": "No visits yet",
	"popover.stats.recentVisitsUnknownLocation": "Unknown region",
	"popover.stats.recentVisitsUnknownOs": "Unknown OS",
	"popover.stats.recentVisitLine": "{os} visitor from {location}",
};

const translations: Record<Language, Translations> = { zh, en };

let currentLanguage: Language = "zh";

export function setLanguage(lang: Language): void {
	currentLanguage = lang;
}

export function getLanguage(): Language {
	return currentLanguage;
}

export function t(key: string, replacements?: Record<string, string>): string {
	let str = translations[currentLanguage][key] ?? translations.en[key] ?? key;
	if (replacements) {
		for (const [k, v] of Object.entries(replacements)) {
			str = str.replace(`{${k}}`, v);
		}
	}
	return str;
}

export function formatPageCount(count: number): string {
	if (currentLanguage === "zh") {
		let n: string;
		if (count >= 100_000_000) {
			n = (count / 100_000_000).toFixed(1) + "亿";
		} else if (count >= 10_000) {
			const wan = count / 10_000;
			n = (wan >= 100 ? Math.round(wan).toLocaleString("zh-CN") : wan.toFixed(1)) + "万";
		} else {
			n = count.toLocaleString("zh-CN");
		}
		return `可发布${n}个页面`;
	} else {
		let n: string;
		if (count >= 1_000_000_000) {
			n = (count / 1_000_000_000).toFixed(1) + "B";
		} else if (count >= 1_000_000) {
			n = (count / 1_000_000).toFixed(1) + "M";
		} else {
			n = (count / 1_000).toFixed(1) + "K";
		}
		return `~${n} pages`;
	}
}
