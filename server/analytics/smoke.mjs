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
