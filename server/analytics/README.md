# Link Trace Analytics · Rust MVP

为每个 Obsidian 库提供独立的累计浏览量、估算访客、90 天 UTC 趋势、阅读统计和最近 5 次访问详情。适用于自建测试。现阶段匿名注册和公开上报都没有内置配额，对外开放前请配置限流并评估存储增长。

## 本机试用

在本目录执行以下命令。首次启动生成一次数据库密码，后续复用同一份 `.env` 和数据库卷。

```sh
test -f .env || (umask 077 && printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 32)" > .env)
docker compose up -d --build
curl -i http://127.0.0.1:8788/healthz
```

健康检查返回 204。Compose 的 PostgreSQL 17 仅在内部网络可用，API 只映射到本机。使用 `docker compose down` 停止服务并保留数据卷。此配置供本地测试，生产环境应单独创建仅有本库权限的数据库角色。

已有 PostgreSQL 时，可在本目录设置 `DATABASE_URL` 指向专用的空数据库，使用 Rust 1.95 运行 `cargo run --locked`。启动时从当前工作目录的 `migrations/` 执行 SQLx 迁移。默认监听 `127.0.0.1:8788`，用 `LISTEN_ADDR` 修改。数据库连接池上限 8。

## 接入插件

1. 打开「分享统计 → 启用访问统计」。插件优先使用 `https://stats.viii.me`，备用地址为 `https://stats.tcyeee.top`，两者必须连接同一数据库，无需填写地址或密钥。开发者测试自建实例时可修改 `src/analytics/link-trace.ts` 中的 `ORIGIN` 并重新构建插件。本机地址只适合本地测试。
2. 在线发布或更新笔记。首次发布自动在服务端注册库凭证，插件按服务地址保存在 Obsidian SecretStorage。不要把它写入公开 HTML、笔记或仓库。当前没有凭证找回功能，丢失凭证会失去旧统计的读取权限。
3. 用浏览器打开分享链接，再刷新分享面板或统计页。列表只读本库计数和最近访问时间，详情页可切换 7、30 和 90 天趋势，分享面板默认展示近 7 天趋势，展开后可切换 7、14、30 天。未注册页面显示未知，已注册且无人访问的页面显示 0。
4. 注册失败会提示并继续发布未埋点的页面，恢复后需重新发布。切换、关闭或更换后端也需要更新原页面。旧 GoatCounter 页面不会自动迁移，旧 HTML 在替换前仍按原配置上报。

## 数据和边界

- 每个库持有随机凭证，服务端仅存 SHA-256 摘要。插件用凭证对规范化的域名、协议、端口和路径做 HMAC-SHA256，生成不含明文链接的公开页面 ID。同库同地址重复发布沿用 ID，换域名或换库会生成新 ID，复用旧地址也会沿用旧计数。
- 页面使用无凭证、无 Referer 的 POST。每次打开计一次 PV，包含刷新、作者访问以及可执行脚本的机器人。阅读更新不增加 PV。拦截、离线或 CSP 限制会漏计。任何知道页面 ID 的人都能上报，不能据此确认访问者身份。
- 不采集标题、正文、完整 URL 或来源。网络连接仍会传输客户端 IP，浏览器可能携带 Origin、User-Agent 等请求头。基础统计不保存原始 IP 和 User-Agent。新版插件启用访问统计时会自动请求访问明细。支持明细的服务会保存这些字段，反向代理需单独配置日志。
- 累计计数持续保留。趋势、阅读数据、访客摘要及访问明细按 UTC 自然日保留含今天的 90 天。基础统计只保留最后 5 次的时间。每小时清理一次。备份和代理日志的保留策略由部署者负责。
- 同一数据库事务内更新累计和每日计数。页面下架不会删除统计或撤销公开 ID。暂不支持跨设备密钥恢复和历史导入。

## 访客估算与升级

先升级主备服务，启动时自动应用截至 `0004_visit_details.sql` 的迁移，再用新版插件重新发布分享页。旧实例的清理任务会按 30 天删除数据，请停止所有旧实例。之前已清理的记录和从未记录的 IP 无法恢复，升级初期 90 天数据可能不完整。历史 PV 和趋势不受影响。旧脚本发空请求，仍可计 PV，历史数据无法补算 UV。

- 新版网页用 `crypto.getRandomValues` 生成每页独立的 128 位随机标识，在 localStorage 中保存标识和到期时间。新标识自生成起有效 90 天，刷新不会续期。过期条目在下次访问时替换，浏览器不会自动删除。禁用存储或写入失败时不估算 UV，仍可上报 PV 和阅读数据。
- 服务端只保存页面 ID 与标识组合后的 SHA-256 摘要和最近访问的 UTC 日期。近 7、14、30、90 个 UTC 自然日内分别按单页摘要去重，过期数据每小时清理。使用同一浏览器的多人可能被合并，清理存储、更换设备或标识到期可能被重复计算。
- 详情中的 `visitors` 以 `7`、`14`、`30`、`90` 为键返回各区间估算值。每日 `measured` 为携带有效标识的浏览量，用于显示覆盖情况。某区间有浏览但没有有效标识时，插件显示「—」。
- 反向代理不要记录请求正文。持有页面 ID 的人可伪造访问并增加随机标识记录，需为公开采集端点设置请求速率和存储告警。

## 阅读统计

注册页面时，服务端通过响应头 `X-Link-Trace-Reading: 1` 声明支持阅读统计。代理应保留此头。新版插件连接旧服务时仍生成原有 PV/UV 脚本。升级后需重新发布，关闭统计后也需重新发布才能停止采集。旧记录缺失的字段显示「—」。

- 每次打开生成独立的 128 位随机 `visit`，仅存于页面内存。首次 POST 携带该值和可选的 `visitor`。同页同次打开在保留期内重试只计一次。服务端按页面保存访问标识的摘要，基础阅读记录不包含访客标识。
- 页面可见时计时。连续 30 秒没有指针、按键、触摸或滚动活动后暂停，恢复活动或切回前台后继续。每 10 秒检查一次，并在隐藏或离开时提交变化。单次有效时长上限 24 小时。离线、立即关闭或浏览器终止可能导致样本缺失。
- 正文进度按视口下缘到达的最深位置计算，排除页脚。目录跳转同样计入。普通图片加载前暂缓上报进度，布局变化后按新高度修正。到达文末仅表示文末曾出现在视口内。
- 更新用 `text/plain` 发送 JSON，例如 `{"visit":"0123456789abcdef0123456789abcdef","seq":2,"activeMs":15000,"progress":62,"oneScreen":false}`。进度不可用时省略最后两个字段。每次访问只保留一个汇总值，按递增序号覆盖，不保留操作或滚动轨迹。重复、乱序或找不到原访问的更新不增加浏览量或时长。
- 以打开时的 UTC 日期归属所有更新。只保留含今天在内的 90 个 UTC 自然日，每小时清理。页面长期保留首次使用新版脚本的 UTC 日期 `readingSince`。详情的 `visits` 与 `recent` 顺序一一对应。按所选天数分别求和后，平均有效时长为 `activeMs / durationSamples`，文末到达率为 `reachedEnd / progressSamples`。分母为零时显示「—」。一屏短文计入分子和分母，另列 `oneScreen` 数量。
- 为提供阅读背景，服务端从请求头粗略判断手机、平板、电脑或未知。省级地区默认未知。仅当服务只能经由可信代理访问，且代理会覆盖客户端同名头时，才设置 `TRUST_REGION_HEADER=1`。代理须从可信数据源写入 `X-Link-Trace-Region`，仅支持白名单内的省级代码（如 `CN-SH`、`CN-GD`）。未知或更细的地区会被丢弃。服务不查询外部 IP 接口。

## 反向代理

开发环境只在本机测试。已有 Nginx 的主机可在独立 HTTPS 虚拟主机或现有站点的独立路径上转发 `/v1/`。保留客户端 Authorization，禁止沿用 GoatCounter 的只读令牌注入。以下为起步示例，需按真实流量调整。若 Nginx 在容器中，请改用同网络的服务名。

```nginx
# http 块
limit_req_zone $binary_remote_addr zone=lt_register:1m rate=5r/m;
limit_req_zone $binary_remote_addr zone=lt_api:10m rate=20r/s;

# HTTPS server 块
location = /v1/register {
    access_log off;
    limit_req zone=lt_register burst=3 nodelay;
    proxy_pass http://127.0.0.1:8788;
}
location ^~ /v1/ {
    access_log off;
    limit_req zone=lt_api burst=40 nodelay;
    proxy_set_header Authorization $http_authorization;
    proxy_set_header X-Link-Trace-IP $remote_addr;
    proxy_set_header X-Link-Trace-Region "";
    proxy_pass http://127.0.0.1:8788;
}
```

## 启用完整 IP 和省份

1. 在主备域名的 Nginx 中按上例覆盖两个请求头，确保应用端口只能由可信代理访问。如有 CDN 或负载均衡，按 [NGINX Real IP 文档](https://nginx.org/en/docs/http/ngx_http_realip_module.html) 仅信任其出口网段，使用供应商覆盖的客户端地址头还原 `$remote_addr`。检查 `nginx -t` 并重载。禁止直接转发客户端自报的 IP 或地区。
2. 准备 [MaxMind GeoLite2 City 或 GeoIP2 City](https://dev.maxmind.com/geoip/docs/databases/city-and-country/) 的 MMDB 文件，放到 `server/analytics/geoip/GeoLite2-City.mmdb`。确保容器用户 65534 可读。该目录只读挂载，不打包进镜像。定期更新数据库，替换后重启服务以重新加载。
3. 在本目录现有 `.env` 中保留数据库密码，增加以下设置。两个域名必须指向配置一致的新版服务。

   ```dotenv
   TRUST_IP_HEADER=1
   GEOIP_CITY_DB=/app/geoip/GeoLite2-City.mmdb
   ```

   执行 `docker compose up -d --build analytics`，检查 `/healthz` 返回 204。非容器部署用本机文件路径。若代理已按规范提供省份代码，可以省略 MMDB 并设置 `TRUST_REGION_HEADER=1`，有效的代理地区优先。两者均未配置时，省份显示未知。指定文件无法读取时启动会报错。
4. 在插件「分享统计」中启用访问统计，重新发布已有页面。插件会自动请求记录完整 IP 和访问明细。网页顶部会提示读者。关闭后也要重新发布，已有资料按原期限清理。用已知出口网络打开页面，在单篇详情核对 IP 和地区。代理、VPN 或运营商出口会影响结果。单靠 IP 无法判断个人身份或实际所在地。

**数据范围**。仅当服务开启 `TRUST_IP_HEADER=1`、持令牌的发布者用 `?details=true` 注册此页、且新版脚本发来 `details` 时记录扩展字段。注册响应的 `X-Link-Trace-Details: 1` 和 `X-Link-Trace-Reading: 1` 必须透传给插件。缺少支持时插件提示并回退到基础统计。不要把数据库或原始备份公开。

每次打开在 `readings` 中保留一行。用 `page_id` 和 `view_no` 关联时间、阅读与设备，按页面内的 `visitor_hash` 做回访分析。访问时间取服务端首次接受的 UTC 时间。扩展字段包括 IPv4/IPv6（PostgreSQL `inet`）、User-Agent（最多 512 字节）、首选语言、视口宽高和 UTC 偏移分钟数。仅从代理覆盖的单值 `X-Link-Trace-IP` 读取地址，非法或缺失时留空。浏览器不查询或上报 IP，不将地址发送给第三方。地区仅解析到省级。查询接口不返回访客摘要、User-Agent、语言或视口等预留字段。

仅在已采集访问明细且有访客标识时，所属库的详情和历史接口返回可选字段 `visitorKey`，用于在同一页面内按匿名浏览器归组。该值是页面范围内已有摘要的十六进制表示，不包含浏览器存储的原始标识。

详情返回最近 5 条，若 `olderBefore` 非空，将其作为 `before` 请求历史接口。每次按访问序号降序返回最多 25 条扩展记录，继续使用响应的 `olderBefore`，直到为空。窗口内新增访问不会打乱已开始的分页。接口要求所属库的令牌。

## 停用旧统计服务

先发布新版插件并通知用户升级、重新发布旧页面。新版插件只访问 `/v1/`，无法修改已经上传的 HTML。未升级的插件仍依赖旧统计接口，停服后无法读取统计。

停用 GoatCounter 时保留 `stats.viii.me` 和 `stats.tcyeee.top` 的 TLS 和 `/v1/` 路由。旧页面需重新发布一次才能自动切换。移除旧统计代理及其令牌注入后，可在同一 HTTPS 站点保留下面两条精确匹配规则，避免尚未重新发布的页面请求失效的脚本。空脚本不采集数据，旧版缓存脚本发往 `/count` 的请求也会被丢弃。

```nginx
location = /count.js {
    access_log off;
    default_type application/javascript;
    return 200 "/* retired */";
}
location = /count {
    access_log off;
    return 204;
}
```

## 验收

在一次性测试数据库上启动服务后运行 `node smoke.mjs`（Node 22，可用 `TEST_PORT` 指定端口）。会创建两个测试库和一个页面，验证令牌隔离、跨库拒绝、并发上报与去重、旧脚本兼容、重复注册、每日序列、最近访问、重复和乱序阅读上报、设备及地区。运行脚本时的 `TRUST_REGION_HEADER` 和 `TRUST_IP_HEADER` 应和测试实例一致。建议分别以两个开关全关和全开的配置测试 IPv4/IPv6、分页、重试和跨库隔离。脚本会留下测试数据。

| 方法 | 路径 | 操作 |
| --- | --- | --- |
| GET | /healthz | 检查数据库连接 |
| POST | /v1/register | 匿名申请令牌 |
| PUT | /v1/pages/{id} | 持令牌注册或复用本库页面 |
| POST | /v1/collect/{id} | 匿名打开，正文为含 visit、可选 visitor 的 JSON，兼容原有 32 位十六进制标识或空正文 |
| POST | /v1/reading/{id} | 匿名更新已有访问的阅读汇总 |
| GET | /v1/stats | 持令牌读取本库页面 ID、累计 PV 和近 90 天最后访问时间 lastVisit |
| GET | /v1/stats/{id} | 持令牌读取本库页面的累计、区间 UV、趋势和最近访问 |
| GET | /v1/stats/{id}/visits?before={view_no} | 持令牌分页读取本库页面的访问明细 |
