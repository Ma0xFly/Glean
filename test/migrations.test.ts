import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { startTestServer } from "./helpers.ts";

const EXPECTED_TABLES = [
  "block_hits",
  "block_rules",
  "collection_runs",
  "engagement_limits",
  "exception_rules",
  "feedback",
  "item_recommendations",
  "item_tags",
  "items",
  "keywords",
  "label_assignments",
  "model_call_failures",
  "model_judgments",
  "model_screenings",
  "settings",
  "tags",
  "topics",
  "wechat_subscriptions",
];

test("空数据库启动后自动建出全部表，并开启 WAL", async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  const db = new DatabaseSync(server.dbPath, { readOnly: true });
  t.after(() => db.close());

  const tables = (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as { name: string }[]
  ).map((row) => row.name);
  assert.deepEqual(tables, [...EXPECTED_TABLES].sort());

  const journal = db.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
  assert.equal(journal.journal_mode, "wal");

  const version = db.prepare("PRAGMA user_version").get() as { user_version: number };
  assert.ok(version.user_version >= 1);
});
