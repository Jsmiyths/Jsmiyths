import { adafruitFailure, aio, bridgeStatus, commandFeed, feedValue, mode, publish, publishRoutineRequest, routineStatus, statusFeed } from "./adafruit.js";

const calibrationAnchors = [
  [[0, 0, 0], [0, 0, 0]],
  [[255, 255, 255], [255, 255, 222]],
  [[255, 0, 0], [255, 0, 0]],
  [[0, 255, 0], [20, 255, 0]],
  [[0, 0, 255], [0, 0, 222]],
  [[255, 255, 0], [255, 165, 0]],
  [[128, 0, 255], [128, 0, 222]],
  [[0, 255, 255], [0, 255, 222]],
];

function outputColor({ color, brightness, colorMode }) {
  if (colorMode === "raw") return color;
  const nominal = [color.r, color.g, color.b];
  const orangeGreen = 18 - 6 * Math.max(0, brightness - 50) / 50;
  const anchors = [...calibrationAnchors, [[255, 128, 0], [255, orangeGreen, 0]]];
  const correction = [0, 0, 0];
  let totalWeight = 0;
  const rgb = ([r, g, b]) => ({ r, g, b });
  const byte = (value) => Math.max(0, Math.min(255, Math.round(value)));

  // Blend channel corrections by inverse squared RGB distance.
  for (const [reference, raw] of anchors) {
    const distance = reference.reduce((sum, channel, i) => sum + (channel - nominal[i]) ** 2, 0);
    if (distance === 0) return rgb(raw.map(byte));
    const weight = 1 / distance;
    totalWeight += weight;
    raw.forEach((channel, i) => { correction[i] += weight * (channel - reference[i]); });
  }
  return rgb(nominal.map((channel, i) => byte(channel + correction[i] / totalWeight)));
}

const version = "2026-07-28";
const initial = { power: false, color: { r: 255, g: 204, b: 128 }, brightness: 50, revision: 0, colorMode: "nominal" };
const integer = (maximum) => ({ type: "integer", minimum: 0, maximum });
const properties = {
  power: { type: "boolean" },
  color: {
    type: "object", additionalProperties: false, required: ["r", "g", "b"],
    properties: { r: integer(255), g: integer(255), b: integer(255) },
  },
  brightness: integer(100),
  colorMode: { type: "string", enum: ["nominal", "raw"], description: "Requires color. Defaults to nominal. Raw RGB bypasses calibration." },
};
const colorModeSchema = { type: "string", enum: ["nominal", "raw"] };
const routineSchema = (properties, required = []) => ({
  type: "object", additionalProperties: false, properties, required,
});
const routineIdSchema = { type: "string", minLength: 1, maxLength: 79, pattern: "^[A-Za-z0-9_-]+$" };
const routineWrite = { readOnlyHint: false, openWorldHint: true, idempotentHint: false };

const tools = [
  {
    name: "get_light_status", description: "Read desired lighting, operating mode, and ESP32 connectivity and delivery status.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "set_light", description: "Update the desired light. In physical mode, publish to Adafruit IO and check get_light_status for transmission. Provide at least one field. Brightness is a whole percent, and color requires r, g and b values from 0 to 255. Colors are nominal by default. Set colorMode to raw with an explicit color to bypass calibration. Returns the new revision.",
    inputSchema: { type: "object", additionalProperties: false, minProperties: 1, dependentRequired: { colorMode: ["color"] }, properties },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "schedule_routine",
    description: "Schedule a one-time lighting routine on the ESP32. Provide a Unix start time in milliseconds, 3 seconds to 48 hours ahead, and 2 to 8 points as [seconds, red, green, blue, brightnessPercent]. Begin at second zero, increase offsets strictly, and finish within 3600 seconds. RGB is nominal unless colorMode is raw. Replaces a stored routine. A running routine cannot be replaced. Check get_routine_status using the returned requestId to confirm device storage.",
    inputSchema: routineSchema({
      startAtMs: { type: "integer", minimum: 0 },
      points: { type: "array", minItems: 2, maxItems: 8, items: {
        type: "array", minItems: 5, maxItems: 5, items: { type: "integer", minimum: 0, maximum: 3600 },
      } },
      colorMode: colorModeSchema,
    }, ["startAtMs", "points"]),
    annotations: routineWrite,
  },
  {
    name: "get_routine_status",
    description: "Read the ESP32's latest reported routine and its state. Optionally provide a requestId to verify device acknowledgment of scheduling or cancellation.",
    inputSchema: routineSchema({ requestId: routineIdSchema }),
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "cancel_routine",
    description: "Request cancellation of a specific stored or running routine by routineId. Check get_routine_status using the returned requestId for confirmation.",
    inputSchema: routineSchema({ routineId: routineIdSchema }, ["routineId"]),
    annotations: routineWrite,
  },
];

const json = (data, status = 200) => Response.json(data, {
  status, headers: { "Cache-Control": "no-store" },
});
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const within = (value, maximum) => Number.isInteger(value) && value >= 0 && value <= maximum;

function validate(values) {
  if (!object(values) || !Object.keys(values).length ||
      Object.keys(values).some((key) => !Object.hasOwn(properties, key))) {
    return "Provide at least one of power, color or brightness, with no extra fields.";
  }
  if ("colorMode" in values && (!("color" in values) || !["nominal", "raw"].includes(values.colorMode))) {
    return "Color mode must be nominal or raw and requires an explicit color.";
  }
  if ("power" in values && typeof values.power !== "boolean") return "Power must be true or false.";
  if ("brightness" in values && !within(values.brightness, 100)) return "Brightness must be a whole percent from 0 to 100.";
  if ("color" in values) {
    const { color } = values;
    if (!object(color) || Object.keys(color).length !== 3 ||
        !["r", "g", "b"].every((key) => within(color[key], 255))) {
      return "Color must contain exactly r, g and b integers from 0 to 255.";
    }
  }
}

function state(row) {
  return row ? {
    power: Boolean(row.power), color: { r: row.red, g: row.green, b: row.blue },
    brightness: row.brightness, revision: row.revision, colorMode: row.color_mode,
  } : initial;
}

function describeLight(light) {
  return { ...light, rawColor: outputColor(light) };
}

async function read(db, user) {
  return state(await db.prepare("SELECT * FROM light WHERE user_id = ?").bind(user).first());
}

async function write(env, user, values) {
  const db = env.DB;
  const power = values.power === undefined ? null : Number(values.power);
  const { r = null, g = null, b = null } = values.color ?? {};
  const update = db.prepare(`
    INSERT INTO light (user_id, power, red, green, blue, brightness, revision, color_mode)
    VALUES (?1, COALESCE(?2, 0), COALESCE(?3, 255), COALESCE(?4, 204),
            COALESCE(?5, 128), COALESCE(?6, 50), 1, COALESCE(?7, 'nominal'))
    ON CONFLICT(user_id) DO UPDATE SET
      power = COALESCE(?2, power), red = COALESCE(?3, red),
      green = COALESCE(?4, green), blue = COALESCE(?5, blue),
      brightness = COALESCE(?6, brightness), revision = revision + 1,
      color_mode = COALESCE(?7, color_mode)
    RETURNING *
  `).bind(user, power, r, g, b, values.brightness ?? null, values.color ? (values.colorMode ?? "nominal") : null);
  const light = describeLight(state(await update.first()));
  if (mode(env) === "simulation") return { ...light, mode: "simulation", delivery: "simulated" };
  try {
    const command = await publish(env, { ...light, color: light.rawColor });
    return { ...light, mode: "physical", delivery: "published", commandId: command.id, expiresAtMs: command.expiresAtMs };
  } catch {
    return { ...light, mode: "physical", delivery: "publish_unconfirmed" };
  }
}

function toolResult(value, isError = false) {
  return { content: [{ type: "text", text: isError ? value : JSON.stringify(value) }],
    ...(isError ? { isError } : { structuredContent: value }) };
}

const validId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,79}$/.test(value);

function schedulePoints(args, now) {
  if (!Number.isSafeInteger(args.startAtMs) || args.startAtMs < now + 3000 || args.startAtMs > now + 172800000) {
    return "Start time must be 3 seconds to 48 hours ahead, as Unix milliseconds.";
  }
  if (!Array.isArray(args.points) || args.points.length < 2 || args.points.length > 8) {
    return "Provide 2 to 8 routine points.";
  }
  if ("colorMode" in args && !colorModeSchema.enum.includes(args.colorMode)) {
    return "Color mode must be nominal or raw.";
  }
  let previous = -1;
  const points = [];
  for (const point of args.points) {
    if (!Array.isArray(point) || point.length !== 5) return "Each point needs [seconds, red, green, blue, brightnessPercent].";
    const [seconds, r, g, b, brightness] = point;
    if (!within(seconds, 3600) || (previous === -1 ? seconds !== 0 : seconds <= previous) ||
        ![r, g, b].every((channel) => within(channel, 255)) || !within(brightness, 100)) {
      return "Offsets must start at 0 and increase through 3600 seconds. Use integer RGB (0–255) and brightness (0–100).";
    }
    previous = seconds;
    const raw = outputColor({ color: { r, g, b }, brightness, colorMode: args.colorMode });
    points.push([seconds, raw.r, raw.g, raw.b, brightness]);
  }
  return points;
}

async function routineTool(env, name, args) {
  const schema = tools.find((tool) => tool.name === name).inputSchema;
  if (!object(args) || Object.keys(args).some((key) => !Object.hasOwn(schema.properties, key)) ||
      schema.required.some((key) => !Object.hasOwn(args, key))) {
    return toolResult("Invalid routine tool arguments.", true);
  }
  const operatingMode = mode(env);
  if (name === "get_routine_status") {
    if ("requestId" in args && !validId(args.requestId)) return toolResult("Invalid request ID.", true);
    const status = operatingMode === "physical" ? await routineStatus(env, args.requestId) : { routine: null };
    return toolResult({ mode: operatingMode, ...status });
  }
  let packet;
  if (name === "schedule_routine") {
    const points = schedulePoints(args, Date.now());
    if (typeof points === "string") return toolResult(points, true);
    packet = { type: "routine", startAtMs: args.startAtMs, points };
  } else {
    if (!validId(args.routineId)) return toolResult("Invalid routine ID.", true);
    packet = { type: "cancelRoutine", routineId: args.routineId };
  }
  if (operatingMode === "simulation") return toolResult({ mode: operatingMode, delivery: "simulated", command: packet });
  if (!env.AIO_KEY?.trim()) return toolResult("Adafruit IO is not configured.", true);
  const delivery = await publishRoutineRequest(env, packet);
  return toolResult({ mode: operatingMode, ...delivery,
    routineId: packet.routineId ?? delivery.requestId,
    ...(packet.type === "routine" ? { startAtMs: packet.startAtMs } : {}) });
}

async function mcp(request, env, user) {
  const db = env.DB;
  let rpc;
  try { rpc = await request.json(); } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }
  const id = rpc?.id ?? null;
  const error = (code, message) => json({ jsonrpc: "2.0", id, error: { code, message } });
  const result = (value) => json({ jsonrpc: "2.0", id, result: value });
  if (!object(rpc) || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") return error(-32600, "Invalid request");
  if (rpc.method === "server/discover") return result({ supportedVersions: [version], capabilities: { tools: {} } });
  if (rpc.method === "tools/list") return result({ tools });
  if (rpc.method !== "tools/call") return error(-32601, "Method not found");
  if (!user) return json({ error: "ChatGPT sign-in required" }, 401);
  const args = rpc.params?.arguments === undefined ? {} : rpc.params.arguments;
  try {
    switch (rpc.params?.name) {
      case "get_light_status":
        if (!object(args) || Object.keys(args).length) return result(toolResult("This tool accepts no arguments.", true));
        return result(toolResult({ ...describeLight(await read(db, user)), mode: mode(env), bridge: await bridgeStatus(env) }));
      case "set_light": {
        const invalid = validate(args);
        if (invalid) return result(toolResult(invalid, true));
        return result(toolResult(await write(env, user, args)));
      }
      case "schedule_routine":
      case "get_routine_status":
      case "cancel_routine":
        return result(await routineTool(env, rpc.params.name, args));
      default:
        return error(-32602, "Unknown tool");
    }
  } catch {
    return result(toolResult("Lighting storage is temporarily unavailable.", true));
  }
}

function dashboard(light, operatingMode, bridge, configured) {
  const { power, color: { r, g, b }, brightness, revision } = light;
  const hex = "#" + [r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("").toUpperCase();
  const color = `rgb(${r},${g},${b})`;
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Smart Room Lab</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#10141c;color:#f1f4fb;font:1rem/1.5 system-ui,sans-serif}
main{width:min(100% - 2rem,48rem);margin:clamp(2rem,8vw,6rem) auto}
h1{font-size:clamp(2rem,7vw,3.5rem);letter-spacing:-.055em;line-height:1.05;margin:0}
header p,dt,.rgb{color:#aebbd0} header p{margin:.65rem 0 1.7rem}
section{margin-bottom:1rem;background:#171e2b;border:1px solid #344158;border-radius:1.25rem;overflow:hidden}
.preview{min-height:11rem;display:grid;place-items:center;background:#0b101a}
.lamp{width:6rem;aspect-ratio:1;border:1px solid #6d7e99;border-radius:50%;background:${power ? color : "#253146"};opacity:${power ? 0.2 + brightness * 0.008 : 1};box-shadow:${power ? "0 0 5rem " + color : "none"}}
.details{padding:1.4rem} h2{margin:0;font-size:1.3rem}
dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(7rem,1fr));gap:1rem;margin:1rem 0}
dt{font-size:.9rem} dd{margin:.2rem 0 0;font-weight:650} .rgb{font-size:.875rem;font-weight:400}
a{display:inline-block;color:#dce9ff;background:#273751;border-radius:.55rem;padding:.5rem .85rem;text-decoration:none}
button{font:inherit;cursor:pointer}
a:hover{background:#34496b} a:focus-visible{outline:2px solid #dce9ff;outline-offset:3px}
</style>
<main><header><h1>Smart Room Lab</h1><p>${operatingMode === "simulation" ? "Simulated lighting" : "Physical lighting"}</p></header>
<section aria-labelledby="state"><div class="preview" aria-hidden="true"><div class="lamp"></div></div>
<div class="details"><h2 id="state">Desired state</h2><dl>
<div><dt>Power</dt><dd>${power ? "On" : "Off"}</dd></div>
<div><dt>Color</dt><dd>${hex}<br><span class="rgb">RGB ${r}, ${g}, ${b}</span></dd></div>
<div><dt>Brightness</dt><dd>${brightness}%</dd></div>
<div><dt>Revision</dt><dd>${revision}</dd></div>
</dl><a href="/">Refresh state</a></div></section><section class="details"><h2>Adafruit IO</h2>
<dl><div><dt>ESP32</dt><dd>${bridge.connection}</dd></div><div><dt>Command delivery</dt><dd>${bridge.delivery}</dd></div></dl>
${configured && operatingMode === "simulation" ? '<form method="post" action="/api/adafruit/verify"><button>Verify feeds with an expired command</button></form>' : ""}
</section></main></html>`;
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const user = request.headers.get("oai-authenticated-user-id");
    if (pathname === "/mcp" && request.method === "POST") return mcp(request, env, user);
    if (pathname === "/api/adafruit/verify" && request.method === "POST") {
      if (!user) return json({ error: "ChatGPT sign-in required" }, 401);
      if (request.headers.get("Origin") !== new URL(request.url).origin) return json({ error: "Same-origin request required" }, 403);
      if (mode(env) !== "simulation" || !env.AIO_KEY) return json({ error: "Verification requires simulation mode and AIO_KEY" }, 409);
      try {
        const [commands, statuses] = await Promise.all([
          aio(env, commandFeed, "/data?limit=1"), aio(env, statusFeed, "/data?limit=1"),
        ]);
        const light = await read(env.DB, user);
        const command = await publish(env, { ...light, color: outputColor(light) }, true);
        const readback = await aio(env, commandFeed, "/data?limit=10");
        const confirmed = readback.data.some((point) => {
          const value = feedValue(point);
          return value?.id === command.id && value.expiresAtMs === command.expiresAtMs;
        });
        return json({
          commandFeedRead: commands.status, statusFeedRead: statuses.status,
          expiredCommandPublish: command.httpStatus, readbackConfirmed: confirmed,
          commandId: command.id, expiresAtMs: command.expiresAtMs, checkedAtMs: Date.now(),
        });
      } catch (error) {
        return json(adafruitFailure(error), 502);
      }
    }
    if (pathname === "/" && request.method === "GET") {
      if (!user) return json({ error: "ChatGPT sign-in required" }, 401);
      try {
        return new Response(dashboard(await read(env.DB, user), mode(env), await bridgeStatus(env), Boolean(env.AIO_KEY)), {
          headers: {
            "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'",
          },
        });
      } catch {
        return json({ error: "Lighting storage is temporarily unavailable" }, 503);
      }
    }
    return json({ error: "Not found" }, 404);
  },
};
