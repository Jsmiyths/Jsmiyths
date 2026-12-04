const commandFeed = "room-command";
const statusFeed = "room-status";
const commandTtlMs = 30_000;
const heartbeatTimeoutMs = 90_000;

const mode = (env) => env.PHYSICAL_LIGHTS === "true" ? "physical" : "simulation";

class AdafruitError extends Error {
  constructor(feed, status, message) {
    super(message);
    this.feed = feed;
    this.status = status;
  }
}

function adafruitFailure(error) {
  if (error instanceof AdafruitError) {
    return { feed: error.feed, upstreamStatus: error.status, error: error.message };
  }
  return { error: "Adafruit IO verification could not complete" };
}

async function aio(env, feed, path = "", body) {
  const key = env.AIO_KEY?.trim();
  if (!key) throw new AdafruitError(feed, null, "AIO_KEY is not configured");
  let response;
  try {
    response = await fetch(`https://io.adafruit.com/api/v2/REPLACE_AIO_USERNAME/feeds/${feed}${path}`, {
      method: body ? "POST" : "GET",
      headers: { "X-AIO-Key": key, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
  } catch (error) {
    const message = error?.name === "TimeoutError" ? "Outbound HTTPS timed out" : "Outbound HTTPS failed before an HTTP response";
    throw new AdafruitError(feed, null, message);
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    const message = [payload?.error, payload?.message].find(value => typeof value === "string") ?? "";
    const known = [
      [/invalid api key|invalid key/i, "Invalid API key"],
      [/authentication failed|unauthorized/i, "Authentication failed"],
      [/feed not found/i, "Feed not found"],
      [/user not found/i, "User not found"],
      [/not found/i, "Not found"],
      [/rate limit|throttl/i, "Rate limited"],
    ].find(([pattern]) => pattern.test(message));
    throw new AdafruitError(feed, response.status, known?.[1] ??
      (response.status >= 300 && response.status < 400 ? "Unexpected upstream redirect" : "Adafruit IO rejected the request"));
  }
  try {
    return { status: response.status, data: await response.json() };
  } catch {
    throw new AdafruitError(feed, response.status, "Adafruit IO returned invalid JSON");
  }
}

function feedValue(point) {
  try { return JSON.parse(point.value); } catch { return null; }
}

async function publish(env, light, expired = false) {
  const { power, color: { r, g, b }, brightness } = light;
  const command = {
    id: crypto.randomUUID(), expiresAtMs: Date.now() + (expired ? -commandTtlMs : commandTtlMs),
    power, r, g, b, brightness,
  };
  return sendCommand(env, command);
}

async function sendCommand(env, command) {
  const { status } = await aio(env, commandFeed, "/data", { value: JSON.stringify(command) });
  return { ...command, httpStatus: status };
}

async function publishRoutineRequest(env, payload) {
  const command = { ...payload, id: crypto.randomUUID(), expiresAtMs: Date.now() + commandTtlMs };
  try {
    await sendCommand(env, command);
    return { requestId: command.id, expiresAtMs: command.expiresAtMs, delivery: "published" };
  } catch (error) {
    return { requestId: command.id, expiresAtMs: command.expiresAtMs,
      delivery: "publish_unconfirmed", upstream: adafruitFailure(error) };
  }
}

const routineStates = new Set(["empty", "stored", "running", "completed", "cancelled", "failed", "missed", "storage_error"]);
const routineResults = new Set(["stored", "cancelled", "failed"]);

function statusEvents(points, now) {
  return points.map(feedValue).filter((event) =>
    Number.isSafeInteger(event?.timestampMs) && event.timestampMs > 0 && event.timestampMs <= now);
}

async function routineStatus(env, requestId) {
  if (!env.AIO_KEY) return { connection: "unconfigured", routine: null };
  try {
    const { data } = await aio(env, statusFeed, "/data?limit=50");
    const now = Date.now();
    const events = statusEvents(data, now).sort((a, b) => b.timestampMs - a.timestampMs);
    const latest = events.find((event) => routineStates.has(event.routineState));
    const lastSeenMs = events[0]?.timestampMs ?? null;
    const connection = lastSeenMs !== null && now - lastSeenMs <= heartbeatTimeoutMs ? "online" : "offline";
    const routine = latest ? { routineId: latest.routineId || null, state: latest.routineState,
      startAtMs: latest.routineStartAtMs || null, reportedAtMs: latest.timestampMs } : null;
    const result = { connection, lastSeenMs, routine };
    if (requestId) {
      // Firmware also repeats the last persisted receipt on subsequent heartbeats.
      const receipt = events.find((event) =>
        (event.id === requestId && routineResults.has(event.result)) ||
        (event.routineRequestId === requestId && routineResults.has(event.routineRequestResult)));
      result.receipt = { requestId,
        result: receipt ? (receipt.id === requestId && routineResults.has(receipt.result)
          ? receipt.result : receipt.routineRequestResult) : "unconfirmed",
        reportedAtMs: receipt?.timestampMs ?? null };
    }
    return result;
  } catch (error) {
    return { connection: "unavailable", routine: null, ...adafruitFailure(error) };
  }
}

async function bridgeStatus(env) {
  if (!env.AIO_KEY) return { connection: "unconfigured", delivery: "unknown" };
  try {
    const [commands, statuses] = await Promise.all([
      aio(env, commandFeed, "/data?limit=50"),
      aio(env, statusFeed, "/data?limit=50"),
    ]);
    const command = commands.data.map(feedValue).find((value) => typeof value?.power === "boolean");
    const now = Date.now();
    const events = statusEvents(statuses.data, now);
    const lastSeenMs = events.length ? Math.max(...events.map((event) => event.timestampMs)) : null;
    const ack = command && events.find((event) => event.id === command.id &&
      ["transmitted", "failed"].includes(event.result) &&
      event.timestampMs >= command.expiresAtMs - commandTtlMs &&
      event.timestampMs <= command.expiresAtMs);
    return {
      commandFeedHttpStatus: commands.status,
      statusFeedHttpStatus: statuses.status,
      connection: lastSeenMs !== null && now - lastSeenMs <= heartbeatTimeoutMs ? "online" : "offline",
      lastSeenMs,
      commandId: command?.id ?? null,
      delivery: ack?.result ?? (command ? (command.expiresAtMs <= now ? "expired" : "published") : "none"),
      acknowledgmentTimestampMs: ack?.timestampMs ?? null,
    };
  } catch (error) {
    return { connection: "unavailable", delivery: "unknown", ...adafruitFailure(error) };
  }
}

export { adafruitFailure, aio, bridgeStatus, commandFeed, feedValue, mode, publish, publishRoutineRequest, routineStatus, statusFeed };
