CREATE TABLE devices (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
 digest TEXT NOT NULL, revoked_at INTEGER, heartbeat_at INTEGER,
 last_dispatched TEXT, last_transmitted TEXT, last_transmitted_at INTEGER,
 confirmed TEXT, confirmed_at INTEGER,
 rate_window INTEGER NOT NULL DEFAULT 0, rate_count INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX devices_owner ON devices(owner);
--> statement-breakpoint
CREATE TABLE commands (
 id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id),
 kind TEXT NOT NULL, desired TEXT NOT NULL, revision INTEGER NOT NULL,
 created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
 dispatched_at INTEGER, result TEXT, completed_at INTEGER,
 UNIQUE(device_id, revision)
);
--> statement-breakpoint
CREATE INDEX commands_pending ON commands(device_id, result, revision);
