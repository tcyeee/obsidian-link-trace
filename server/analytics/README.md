# Link Trace Analytics · Rust MVP

为每个 Obsidian 库提供独立的累计浏览量、估算访客、30 天 UTC 趋势和最近 5 次访问时间。适用于自建测试。现阶段匿名注册和公开上报都没有内置配额，对外开放前请配置限流并评估存储增长。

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

1. 打开「分享统计 → 启用访问统计」。插件内置服务地址，无需填写地址或密钥。开发者测试自建实例时可修改 `src/analytics/link-trace.ts` 中的 `ORIGIN` 并重新构建插件。本机地址只适合本地测试。
2. 在线发布或更新笔记。首次发布自动在服务端注册库凭证，插件按服务地址保存在 Obsidian SecretStorage。不要把它写入公开 HTML、笔记或仓库。当前没有凭证找回功能，丢失凭证会失去旧统计的读取权限。
3. 用浏览器打开分享链接，再刷新分享面板或统计页。列表只读本库计数和最近访问时间，详情页可切换 7 天和 30 天趋势，分享面板展示 14 天趋势。未注册页面显示未知，已注册且无人访问的页面显示 0。
4. 注册失败会提示并继续发布未埋点的页面，恢复后需重新发布。切换、关闭或更换后端也需要更新原页面。旧 GoatCounter 页面不会自动迁移，旧 HTML 在替换前仍按原配置上报。

## 数据和边界

- 每个库持有随机凭证，服务端仅存 SHA-256 摘要。插件用凭证对规范化的域名、协议、端口和路径做 HMAC-SHA256，生成不含明文链接的公开页面 ID。同库同地址重复发布沿用 ID，换域名或换库会生成新 ID，复用旧地址也会沿用旧计数。
- 页面内嵌一条无凭证、无 Referer 的 POST。浏览器每次执行计一次 PV，包含刷新、作者访问以及可执行脚本的机器人。拦截、离线或 CSP 限制会漏计。任何知道页面 ID 的人都能上报，不能据此确认访问者身份。
- 不采集标题、正文、完整 URL 或来源。网络连接仍会传输客户端 IP，浏览器可能携带 Origin、User-Agent 等请求头。应用不写入这些字段，反向代理需单独配置日志。
- 累计计数持续保留。仅保留最近 30 天内最后 5 次的时间，趋势按 UTC 自然日保留含今天的 30 天。每小时清理一次。备份和代理日志的保留策略由部署者负责。
- 同一数据库事务内更新累计和每日计数。页面下架不会删除统计或撤销公开 ID。暂不支持地理位置、设备统计、跨设备密钥恢复和历史导入。

## 访客估算与升级

先升级服务，启动时自动应用 `0002_visitors.sql`，再用新版插件重新发布分享页。历史 PV 和趋势不受影响。旧脚本发空请求，仍可计 PV，历史数据无法补算 UV。

- 新版网页用 `crypto.getRandomValues` 生成每页独立的 128 位随机标识，在 localStorage 中保存标识和到期时间。自生成起有效 30 天，刷新不会续期。过期条目在下次访问时替换，浏览器不会自动删除。禁用存储或写入失败时只上报 PV。
- 服务端只保存页面 ID 与标识组合后的 SHA-256 摘要和最近访问的 UTC 日期。近 7、14、30 个 UTC 自然日内分别按单页摘要去重，过期数据每小时清理。使用同一浏览器的多人可能被合并，清理存储、更换设备或标识到期可能被重复计算。
- 详情中的 `visitors` 以 `7`、`14`、`30` 为键返回各区间估算值。每日 `measured` 为携带有效标识的浏览量，用于显示覆盖情况。某区间有浏览但没有有效标识时，插件显示「—」。
- 反向代理不要记录请求正文。持有页面 ID 的人可伪造访问并增加随机标识记录，需为公开采集端点设置请求速率和存储告警。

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
    proxy_pass http://127.0.0.1:8788;
}
```

## 验收

在一次性测试数据库上启动服务后运行 `node smoke.mjs`（Node 22，可用 `TEST_PORT` 指定端口）。会创建两个测试库和一个页面，验证令牌隔离、跨库拒绝、并发上报与去重、旧脚本兼容、重复注册、每日序列和最近访问。脚本会留下测试数据。

| 方法 | 路径 | 操作 |
| --- | --- | --- |
| GET | /healthz | 检查数据库连接 |
| POST | /v1/register | 匿名申请令牌 |
| PUT | /v1/pages/{id} | 持令牌注册或复用本库页面 |
| POST | /v1/collect/{id} | 匿名上报，正文为 32 位十六进制随机标识或空 |
| GET | /v1/stats | 持令牌读取本库页面 ID、累计 PV 和近 30 天最后访问时间 lastVisit |
| GET | /v1/stats/{id} | 持令牌读取本库页面的累计、区间 UV、趋势和最近访问 |
