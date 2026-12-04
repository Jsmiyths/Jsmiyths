import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export function openDb(filename, { legacy = false } = {}) {
  const db = new DatabaseSync(filename);
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'light'").get()) {
    for (const migration of ["0001_light", "0002_devices"]) {
      db.exec(readFileSync(new URL("../drizzle/" + migration + ".sql", import.meta.url), "utf8"));
    }
  }
  if (!legacy && !db.prepare("SELECT 1 FROM pragma_table_info('light') WHERE name = 'color_mode'").get()) {
    db.exec(readFileSync(new URL("../drizzle/0003_color_mode.sql", import.meta.url), "utf8"));
  }
  return {
    close: () => db.close(),
    prepare: (sql) => ({
      bind: (...args) => {
        const params = sql.includes("?1")
          ? [Object.fromEntries(args.map((value, index) => ["?" + (index + 1), value]))]
          : args;
        return {
          first: () => db.prepare(sql).get(...params),
          execute: () => {
            const statement = db.prepare(sql);
            if (statement.columns().length) return { results: statement.all(...params) };
            statement.run(...params);
            return { results: [] };
          },
        };
      },
    }),
    batch: (statements) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map((statement) => statement.execute());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
