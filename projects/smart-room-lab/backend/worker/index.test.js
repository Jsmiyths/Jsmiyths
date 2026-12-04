import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "./test-db.js";
import test from "node:test";
import worker from "./index.js";

test("MCP discovery, validation, persistent revisions, access and dashboard", async () => {
  const folder = mkdtempSync(join(tmpdir(), "light-test-"));
  const filename = join(folder, "state.sqlite");
  let db = openDb(filename);
  try {
    const env = { get DB() { return db; } };
    const rpc = (method, params, user = "owner") => worker.fetch(new Request("https://site.test/mcp", {
      method: "POST", headers: user ? { "oai-authenticated-user-id": user } : {},
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }), env);
    const call = async (name, args, user) => (await (await rpc("tools/call", { name, arguments: args }, user)).json()).result;
    const dashboard = (user) => worker.fetch(new Request("https://site.test/", {
      headers: user ? { "oai-authenticated-user-id": user } : {},
    }), env);

    assert.deepEqual((await (await rpc("server/discover")).json()).result.supportedVersions, ["2026-07-28"]);
    assert.deepEqual((await (await rpc("tools/list")).json()).result.tools.map((tool) => tool.name), ["get_light_status", "set_light", "schedule_routine", "get_routine_status", "cancel_routine"]);
    assert.equal((await rpc("tools/call", { name: "set_light", arguments: { power: true } }, "")).status, 401);
    assert.equal((await dashboard()).status, 401);
    assert.equal((await call("get_light_status")).structuredContent.revision, 0);

    for (const args of [{}, null, [], { power: "true" }, { brightness: 101 }, { brightness: 2.5 },
      { color: { r: 256, g: 0, b: 0 } }, { color: { r: 1, g: 2 } }, { other: 1 }]) {
      assert.equal((await call("set_light", args)).isError, true);
    }
    assert.equal((await call("get_light_status")).structuredContent.revision, 0);
    const state = { power: true, color: { r: 0, g: 64, b: 255 }, brightness: 0, revision: 1 };
    assert.deepEqual((await call("set_light", { power: true, color: state.color, brightness: 0 })).structuredContent, { ...state, colorMode: "nominal", rawColor: { r: 1, g: 60, b: 226 }, mode: "simulation", delivery: "simulated" });
    const updated = await Promise.all([call("set_light", { power: false }), call("set_light", { brightness: 100 })]);
    assert.deepEqual(updated.map((item) => item.structuredContent.revision).sort(), [2, 3]);

    db.close();
    db = openDb(filename);
    assert.deepEqual((await call("get_light_status")).structuredContent, {
      ...state, power: false, brightness: 100, revision: 3, colorMode: "nominal", rawColor: { r: 1, g: 60, b: 226 }, mode: "simulation",
      bridge: { connection: "unconfigured", delivery: "unknown" },
    });
    assert.equal((await call("get_light_status", {}, "another-user")).structuredContent.revision, 0);
    const page = await (await dashboard("owner")).text();
    for (const value of ["Smart Room Lab", "#0040FF", "100%", "<dd>3</dd>"]) assert.ok(page.includes(value));
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("Adafruit feed verification, simulation isolation, and matching acknowledgments", async (t) => {
  const db = openDb(":memory:");
  t.after(() => db.close());
  const env = { DB: db, AIO_KEY: "test-key" };
  const origin = "https://site.test";
  const commands = [];
  const statuses = [];
  const outbound = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.headers["X-AIO-Key"], env.AIO_KEY);
    const path = new URL(url);
    assert.equal(path.origin, "https://io.adafruit.com");
    const points = path.pathname.includes("room-command") ? commands : statuses;
    if (options.method === "GET") return Response.json(points);
    assert.match(path.pathname, /\/REPLACE_AIO_USERNAME\/feeds\/room-command\/data$/);
    const point = JSON.parse(options.body);
    commands.unshift(point);
    return Response.json(point, { status: 201 });
  });
  const request = (path, body, { user = "owner", source = origin } = {}) => worker.fetch(new Request(origin + path, {
    method: "POST", headers: { "oai-authenticated-user-id": user, Origin: source },
    body: body && JSON.stringify(body),
  }), env);
  const call = async (name, args) => (await (await request("/mcp", {
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
  })).json()).result.structuredContent;

  assert.equal((await call("set_light", { brightness: 32 })).delivery, "simulated");
  assert.equal(outbound.mock.callCount(), 0);
  assert.equal((await request("/api/adafruit/verify", null, { user: "" })).status, 401);
  assert.equal((await request("/api/adafruit/verify", null, { source: "https://other.test" })).status, 403);
  const verified = await (await request("/api/adafruit/verify")).json();
  assert.deepEqual([verified.commandFeedRead, verified.statusFeedRead, verified.expiredCommandPublish], [200, 200, 201]);
  assert.equal(verified.readbackConfirmed, true);
  assert.ok(verified.expiresAtMs < verified.checkedAtMs);
  assert.equal(JSON.parse(commands[0].value).brightness, 32);

  env.PHYSICAL_LIGHTS = "true";
  const sent = await call("set_light", { power: true });
  assert.equal(sent.delivery, "published");
  assert.ok(sent.expiresAtMs > Date.now());
  assert.equal(JSON.parse(commands[0].value).brightness, 32);
  const addStatus = (value) => statuses.unshift({ value: JSON.stringify(value) });
  addStatus({ id: "different-command", result: "transmitted", timestampMs: Date.now() });
  addStatus({ result: "heartbeat", timestampMs: Date.now() });
  const pending = (await call("get_light_status")).bridge;
  assert.equal(pending.connection, "online");
  assert.equal(pending.delivery, "published");
  addStatus({ id: sent.commandId, result: "transmitted", timestampMs: Date.now() });
  assert.equal((await call("get_light_status")).bridge.delivery, "transmitted");
});

test("calibration anchors, migration, and repeat delivery through the bridge", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "light-calibration-"));
  const filename = join(folder, "state.sqlite");
  const legacy = openDb(filename, { legacy: true });
  legacy.prepare("INSERT INTO light VALUES (?, ?, ?, ?, ?, ?, ?)").bind("owner", 1, 255, 255, 222, 100, 86).execute();
  legacy.close();
  const db = openDb(filename);
  t.after(() => {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const env = { DB: db, AIO_KEY: "offline", PHYSICAL_LIGHTS: "true" };
  const packets = [];
  let fail = false;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    if (options.method === "GET") return Response.json([]);
    const { r, g, b } = JSON.parse(JSON.parse(options.body).value);
    packets.push([r, g, b]);
    return Response.json({}, { status: fail ? 503 : 201 });
  });
  const call = async (name, args) => (await (await worker.fetch(new Request("https://site.test/mcp", {
    method: "POST", headers: { "oai-authenticated-user-id": "owner" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }), env)).json()).result;
  const set = async (args, expected) => {
    const result = (await call("set_light", args)).structuredContent;
    assert.deepEqual(packets.at(-1), expected);
    assert.deepEqual(Object.values(result.rawColor), expected);
    return result;
  };
  const migrated = (await call("get_light_status")).structuredContent;
  assert.equal(migrated.revision, 86);
  assert.equal(migrated.colorMode, "raw");
  assert.equal(packets.length, 0);
  await set({ brightness: 75 }, [255, 255, 222]);
  assert.equal((await call("set_light", { brightness: 50, colorMode: "raw" })).isError, true);

  for (const [[r, g, b], raw] of [
    [[0, 0, 0], [0, 0, 0]], [[255, 255, 255], [255, 255, 222]],
    [[255, 0, 0], [255, 0, 0]], [[0, 255, 0], [20, 255, 0]],
    [[0, 0, 255], [0, 0, 222]], [[255, 255, 0], [255, 165, 0]],
    [[128, 0, 255], [128, 0, 222]], [[0, 255, 255], [0, 255, 222]],
    [[255, 128, 0], [255, 18, 0]],
  ]) await set({ color: { r, g, b }, brightness: 50 }, raw);

  await set({ brightness: 0 }, [255, 18, 0]);
  await set({ brightness: 10 }, [255, 18, 0]);
  await set({ brightness: 75 }, [255, 15, 0]);
  fail = true;
  assert.equal((await set({ brightness: 100 }, [255, 12, 0])).delivery, "publish_unconfirmed");
  fail = false;
  await set({ brightness: 100 }, [255, 12, 0]);
  await set({ colorMode: "raw", color: { r: 255, g: 128, b: 0 } }, [255, 128, 0]);
  await set({ brightness: 50 }, [255, 128, 0]);
  await set({ color: { r: 255, g: 255, b: 255 } }, [255, 255, 222]);
  await set({ brightness: 10 }, [255, 255, 222]);
  await set({ brightness: 100 }, [255, 255, 222]);
});

test("routine tools validate firmware packets and distinguish publication from device acknowledgment", async (t) => {
  const db = openDb(":memory:");
  t.after(() => db.close());
  const env = { DB: db, AIO_KEY: "offline" };
  const commands = [];
  const statuses = [];
  let failPublish = false;
  const upstream = t.mock.method(globalThis, "fetch", async (url, options) => {
    const feed = new URL(url).pathname.includes("room-status") ? statuses : commands;
    if (options.method === "GET") return Response.json(feed);
    if (failPublish) return Response.json({}, { status: 503 });
    const point = JSON.parse(options.body);
    commands.unshift(point);
    return Response.json(point, { status: 201 });
  });
  const request = (name, args, authenticated = true) => worker.fetch(new Request("https://site.test/mcp", {
    method: "POST", headers: authenticated ? { "oai-authenticated-user-id": "owner" } : {},
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }), env);
  const call = async (name, args) => (await (await request(name, args)).json()).result;
  const fields = (result) => result.structuredContent;
  const startAtMs = Date.now() + 60_000;
  const input = { startAtMs, points: [[0, 255, 128, 0, 75], [20, 255, 255, 255, 100]] };
  const calibrated = [[0, 255, 15, 0, 75], [20, 255, 255, 222, 100]];
  assert.equal((await request("schedule_routine", input, false)).status, 401);
  for (const changes of [
    { startAtMs: Date.now() }, { startAtMs: Date.now() + 172900000 }, { colorMode: "invalid" },
    { points: [[1, 0, 0, 0, 0], [5, 0, 0, 0, 0]] }, { points: [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0]] },
    { points: [[0, 0, 0, 0, 0], [3601, 256, 0, 0, 101]] }, { unauthorized: true },
  ]) assert.equal((await call("schedule_routine", { ...input, ...changes })).isError, true);
  assert.equal((await call("cancel_routine", { routineId: "" })).isError, true);
  assert.deepEqual(fields(await call("schedule_routine", input)), {
    mode: "simulation", delivery: "simulated", command: { type: "routine", startAtMs, points: calibrated },
  });
  assert.equal(fields(await call("cancel_routine", { routineId: "test" })).delivery, "simulated");
  assert.equal(fields(await call("get_routine_status", {})).routine, null);
  assert.equal(upstream.mock.callCount(), 0);

  env.PHYSICAL_LIGHTS = "true";
  const manual = fields(await call("set_light", { color: { r: 255, g: 255, b: 255 }, brightness: 100 }));
  const sent = fields(await call("schedule_routine", input));
  const packet = JSON.parse(commands[0].value);
  assert.equal(sent.delivery, "published");
  assert.equal(sent.requestId, sent.routineId);
  assert.deepEqual(packet, { type: "routine", id: sent.routineId, expiresAtMs: sent.expiresAtMs, startAtMs, points: calibrated });
  assert.ok(packet.expiresAtMs > Date.now() && packet.expiresAtMs <= Date.now() + 30_000);
  const getStatus = async (requestId = sent.requestId) => fields(await call("get_routine_status", { requestId }));
  assert.equal((await getStatus()).receipt.result, "unconfirmed");
  const report = (routineState, extra = {}) => statuses.unshift({ value: JSON.stringify({
    timestampMs: Date.now(), result: "heartbeat", routineId: sent.routineId, routineState,
    routineStartAtMs: startAtMs, ...extra,
  }) });
  report("stored", { id: manual.commandId, result: "transmitted" });
  report("stored", { id: sent.requestId, result: "stored" });
  assert.equal((await getStatus()).receipt.result, "stored");
  assert.equal((await getStatus()).routine.state, "stored");
  assert.equal(fields(await call("get_light_status", {})).bridge.delivery, "transmitted");
  report("running", { routineRequestId: sent.requestId, routineRequestResult: "stored" });
  assert.equal((await getStatus()).routine.state, "running");
  assert.equal((await getStatus()).receipt.result, "stored");

  const cancel = fields(await call("cancel_routine", { routineId: sent.routineId }));
  assert.notEqual(cancel.requestId, sent.requestId);
  assert.deepEqual(JSON.parse(commands[0].value), {
    type: "cancelRoutine", routineId: sent.routineId, id: cancel.requestId, expiresAtMs: cancel.expiresAtMs,
  });
  report("cancelled", { routineRequestId: cancel.requestId, routineRequestResult: "cancelled" });
  assert.equal((await getStatus(cancel.requestId)).receipt.result, "cancelled");
  report("completed");
  assert.equal((await getStatus()).routine.state, "completed");
  assert.equal(fields(await call("get_light_status", {})).revision, 1);

  const raw = { ...input, colorMode: "raw", points: Array.from({ length: 8 }, (_, i) => [i * 500, 255, 255, 222, 100]) };
  await call("schedule_routine", raw);
  assert.deepEqual(JSON.parse(commands[0].value).points, raw.points);
  assert.ok(Buffer.byteLength(commands[0].value) < 512);
  failPublish = true;
  const uncertain = fields(await call("schedule_routine", input));
  assert.equal(uncertain.delivery, "publish_unconfirmed");
  assert.equal((await getStatus(uncertain.requestId)).receipt.result, "unconfirmed");
});
