// Run with Node 22 against an isolated local service and disposable database.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

const port = Number(process.env.TEST_PORT ?? 8788);
const base = `http://127.0.0.1:${port}`;
async function request(path, status, method = "GET", token, body) {
    const response = await fetch(base + path, {
        method, body, headers: token ? { Authorization: "Bearer " + token } : {},
        redirect: "error", signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, status, method + " " + path + " returned " + response.status);
    assert.match(response.headers.get("cache-control"), /no-store/);
    if (status === 200) return response.json();
}

await request("/healthz", 204);
const { token } = await request("/v1/register", 200, "POST");
const other = (await request("/v1/register", 200, "POST")).token;
assert.match(token, /^[a-f0-9]{64}$/);
assert.notEqual(token, other);
const id = randomBytes(32).toString("hex");
const stats = "/v1/stats/" + id;
const page = "/v1/pages/" + id;
const hit = "/v1/collect/" + id;
await request("/v1/stats", 401);
await request(stats, 401, "GET", id);
await request(page, 401, "PUT");
await request("/v1/pages/bad", 400, "PUT", token);
await request(hit, 404, "POST");
await request(page, 204, "PUT", token);
await request(page, 409, "PUT", other);
await request(stats, 404, "GET", other);
assert.deepEqual(await request("/v1/stats", 200, "GET", other), []);
assert.deepEqual(await request("/v1/stats", 200, "GET", token), [{ id, views: 0, lastVisit: null }]);
assert.deepEqual((await request(stats, 200, "GET", token)).recent, []);
const visitor = randomBytes(16).toString("hex");
await request(hit, 400, "POST", undefined, "bad");
await request(hit, 413, "POST", undefined, visitor + "0");
await request(hit, 204, "POST"); // Legacy tracker.
assert.deepEqual((await request(stats, 200, "GET", token)).visitors, { 7: 0, 14: 0, 30: 0 });
await Promise.all(Array.from({ length: 32 }, () => request(hit, 204, "POST", undefined, visitor)));
assert.deepEqual((await request(stats, 200, "GET", token)).visitors, { 7: 1, 14: 1, 30: 1 });
await request(hit, 204, "POST", undefined, randomBytes(16).toString("hex"));
await request(page, 204, "PUT", token);
const data = await request(stats, 200, "GET", token);
assert.equal(data.views, 34);
assert.deepEqual(data.visitors, { 7: 2, 14: 2, 30: 2 });
assert.equal(data.daily.reduce((n, point) => n + point.measured, 0), 33);
assert.deepEqual(await request("/v1/stats", 200, "GET", token), [{ id, views: 34, lastVisit: data.recent[0] }]);
assert.equal(data.daily.length, 30);
assert.equal(data.daily.reduce((n, point) => n + point.count, 0), 34);
assert.equal(data.daily.at(-1).day, new Date().toISOString().slice(0, 10));
assert.equal(data.recent.length, 5);
assert.ok(data.recent.every(t => Number.isFinite(Date.parse(t))));
assert.deepEqual(data.recent.map(Date.parse), data.recent.map(Date.parse).sort((a, b) => b - a));
console.log("Passed: registration, vault isolation, page ownership, concurrent PV/UV, legacy hits, replayed registration, UTC trend and five recent visits.");

// New opens are idempotent per page + visit, independent of visitor storage.
const reading = "/v1/reading/" + id;
const visit = randomBytes(16).toString("hex");
const open = JSON.stringify({ visit, visitor });
const report = (seq, activeMs, progress, oneScreen) =>
    JSON.stringify({ visit, seq, activeMs, progress, oneScreen });
assert.equal(data.readingSince, null);
assert.equal(data.visits[0].activeMs, null);
await request(reading, 204, "POST", undefined, report(99, 1000, 100, true));
await request(hit, 400, "POST", undefined, JSON.stringify({ visit: "bad" }));
await Promise.all(Array.from({ length: 8 }, () => request(hit, 204, "POST", undefined, open)));
const opened = await request(stats, 200, "GET", token);
assert.equal(opened.views, 35);
assert.equal(opened.readingSince, opened.daily.at(-1).day);
assert.deepEqual(opened.visitors, data.visitors);
assert.equal(opened.visits[0].progress, null);
assert.equal(opened.visits[0].activeMs, null);
assert.equal(opened.visits[1].device, null);
await request(reading, 400, "POST", undefined, report(1, -1));
await request(reading, 400, "POST", undefined, report(1, 10, 101, false));
await request(reading, 400, "POST", undefined, report(1, 10, 50, true));
await request(reading, 204, "POST", undefined, report(1, 2000, 100, true));
await Promise.all([3, 2, 3, 1].map(seq =>
    request(reading, 204, "POST", undefined, report(seq, seq * 5000, seq * 20, false))));
const updated = await request(stats, 200, "GET", token);
assert.equal(updated.views, 35);
assert.deepEqual(updated.recent, opened.recent);
assert.deepEqual(updated.visits[0], { device: "unknown", region: null, activeMs: 15000, progress: 60, oneScreen: false });
assert.equal(updated.daily.at(-1).reachedEnd, 0);
assert.equal(updated.daily.at(-1).oneScreen, 0);
for (const progress of [undefined, 100]) {
    const visit = randomBytes(16).toString("hex");
    await request(hit, 204, "POST", undefined, JSON.stringify({ visit }));
    await request(reading, 204, "POST", undefined, JSON.stringify({
        visit, seq: 1, activeMs: 1000, progress, oneScreen: progress === 100 || undefined,
    }));
}
const result = await request(stats, 200, "GET", token);
assert.equal(result.views, 37);
assert.equal(result.visits[0].progress, 100);
assert.equal(result.visits[1].progress, null);
assert.equal(result.visits[2].progress, 60);
assert.equal(result.visits[3].activeMs, null);
assert.deepEqual(result.daily.at(-1), {
    day: result.readingSince, count: 37, measured: 34,
    durationSamples: 3, activeMs: 17000, progressSamples: 2, reachedEnd: 1, oneScreen: 1,
});
console.log("Passed: duplicate opens, replayed and out-of-order snapshots, late layout corrections, partial samples and legacy rows.");

for (const [ua, device, code] of [
    ["Mozilla/5.0 (iPhone) Mobile", "phone", "CN-SH"],
    ["Mozilla/5.0 (iPad) Mobile", "tablet", "CN-SH-district"],
    ["Mozilla/5.0 (Windows NT 10.0)", "desktop", "unrecognized"],
]) {
    const res = await fetch(base + hit, {
        method: "POST", body: JSON.stringify({ visit: randomBytes(16).toString("hex") }),
        headers: { "User-Agent": ua, "X-Link-Trace-Region": code },
    });
    assert.equal(res.status, 204);
    const latest = (await request(stats, 200, "GET", token)).visits[0];
    assert.equal(latest.device, device);
    assert.equal(latest.region, process.env.TRUST_REGION_HEADER === "1" && code === "CN-SH" ? "SH" : null);
}
console.log("Passed: device classification and province-only proxy context.");
