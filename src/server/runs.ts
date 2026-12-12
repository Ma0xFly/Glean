import type { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";

/** 页面固定按这四个信源展示，缺记录的也留一行，用户才能看出「这一轮没跑」。 */
export const COLLECTION_SOURCES = ["bilibili", "x", "wechat", "manual"] as const;
export type CollectionRunSource = (typeof COLLECTION_SOURCES)[number];
export type CollectionRunStatus = "running" | "succeeded" | "failed";

export interface CollectionRunRecord {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  status: CollectionRunStatus;
  receivedCount: number;
  insertedCount: number;
  error: string | null;
}

export interface CollectionRunEntry {
  source: CollectionRunSource;
  run: CollectionRunRecord | null;
}

interface RunRow {
  id: number;
  started_at: string;
  finished_at: string | null;
  status: string;
  received_count: number;
  inserted_count: number;
  error: string | null;
}

/** 每个信源取最近一轮：开始时间相同（例如补跑或时钟精度内连跑两轮）时用自增 id 决胜。 */
export function readCollectionRuns(db: DatabaseSync): CollectionRunEntry[] {
  const latest = db.prepare(
    `SELECT id, started_at, finished_at, status, received_count, inserted_count, error
     FROM collection_runs
     WHERE source = ?
     ORDER BY started_at DESC, id DESC
     LIMIT 1`,
  );

  return COLLECTION_SOURCES.map((source) => {
    const row = latest.get(source) as RunRow | undefined;
    return {
      source,
      run: row
        ? {
            id: Number(row.id),
            startedAt: row.started_at,
            finishedAt: row.finished_at,
            status: row.status as CollectionRunStatus,
            receivedCount: Number(row.received_count),
            insertedCount: Number(row.inserted_count),
            error: row.error,
          }
        : null,
    };
  });
}

/** 运行状态接口；页面 loader 直接调用 readCollectionRuns，不绕 HTTP。 */
export function registerRunRoutes(app: Hono, db: DatabaseSync): void {
  app.get("/api/collection-runs", (c) => c.json({ runs: readCollectionRuns(db) }));
}
