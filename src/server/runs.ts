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

/** 同一轮的多批推送和失败上报共用 startedAt，聚合成一行；只取每个信源最近的 startedAt。 */
export function readCollectionRuns(db: DatabaseSync): CollectionRunEntry[] {
  const latestStart = db.prepare(
    `SELECT started_at
     FROM collection_runs
     WHERE source = ?
     ORDER BY started_at DESC, id DESC
     LIMIT 1`,
  );
  const roundRows = db.prepare(
    `SELECT id, started_at, finished_at, status, received_count, inserted_count, error
     FROM collection_runs
     WHERE source = ? AND started_at = ?
     ORDER BY id ASC`,
  );

  return COLLECTION_SOURCES.map((source) => {
    const latest = latestStart.get(source) as { started_at: string } | undefined;
    if (!latest) return { source, run: null };

    const rows = roundRows.all(source, latest.started_at) as unknown as RunRow[];
    // 状态按失败优先；计数求和；结束时间取最晚的一条；错误按记录顺序拼接。
    const status = rows.some((row) => row.status === "failed")
      ? "failed"
      : rows.some((row) => row.status === "running")
        ? "running"
        : "succeeded";
    const errors = rows
      .map((row) => row.error)
      .filter((error): error is string => typeof error === "string" && error.length > 0);
    let finishedAt: string | null = null;
    for (const row of rows) {
      if (row.finished_at !== null && (finishedAt === null || row.finished_at > finishedAt)) {
        finishedAt = row.finished_at;
      }
    }

    return {
      source,
      run: {
        id: Math.max(...rows.map((row) => Number(row.id))),
        startedAt: latest.started_at,
        finishedAt,
        status: status as CollectionRunStatus,
        receivedCount: rows.reduce((sum, row) => sum + Number(row.received_count), 0),
        insertedCount: rows.reduce((sum, row) => sum + Number(row.inserted_count), 0),
        error: errors.length ? errors.join("；") : null,
      },
    };
  });
}

/** 运行状态接口；页面 loader 直接调用 readCollectionRuns，不绕 HTTP。 */
export function registerRunRoutes(app: Hono, db: DatabaseSync): void {
  app.get("/api/collection-runs", (c) => c.json({ runs: readCollectionRuns(db) }));
}
