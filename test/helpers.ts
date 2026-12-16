import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getRequestListener } from "@hono/node-server";
import { createApp } from "../src/server/app.ts";
import { openDatabase } from "../src/server/db.ts";
import { createModelRunner, type ModelRunner, type ModelRunnerOptions } from "../src/server/model.ts";
import { createServerHandler, type WebHandler } from "../src/server/request.ts";
import { withResponsePolish } from "../src/server/response-polish.ts";

export interface TestServer {
  baseUrl: string;
  dbPath: string;
  /** 传了 model 才存在；测试可以直接 tick，不必等定时器。 */
  modelRunner?: ModelRunner;
  close(): Promise<void>;
}

export interface StartTestServerOptions {
  ingestToken?: string;
  appPassword?: string;
  web?: WebHandler;
  /** 模型网关、模型名和并发；不传就不启动 runner。 */
  model?: Omit<ModelRunnerOptions, "db">;
  /** 用已有数据库启动（评测测试先造样本再经接口读设置）；不传就新建临时库。 */
  dbPath?: string;
  /** 测试静态资源时传入临时 public 根目录。 */
  staticRoot?: string;
}

/** 直接打开同一临时库做测试数据准备；写连接用完即关，避免和服务的连接互相卡住。 */
export function withDb<T>(server: TestServer, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(server.dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return work(db);
  } finally {
    db.close();
  }
}

/**
 * 列表按首次入库时间分组，但入库接口不接收该时间；需要多天数据的测试在临时库里回填采集时间，
 * 只作为测试前置数据，不改服务端行为，断言仍走接口和页面。
 */
export function setFirstSeenAt(server: TestServer, entries: readonly { id: number; firstSeenAt: string }[]): void {
  withDb(server, (db) => {
    const update = db.prepare("UPDATE items SET first_seen_at = ? WHERE id = ?");
    for (const entry of entries) update.run(entry.firstSeenAt, entry.id);
  });
}

export interface SeededScreening {
  isAd?: number;
  actionable?: number;
  topicId: number | null;
}

/** 直接造模型结论，用来测“读取时按当前设置解释”，不经过 runner。 */
export function seedScreening(server: TestServer, itemId: number, screening: SeededScreening): void {
  withDb(server, (db) => {
    const row = db.prepare("SELECT content_hash FROM items WHERE id = ?").get(itemId) as { content_hash: string };
    const probabilities =
      screening.topicId === null ? { none: 1 } : { [`topic:${screening.topicId}`]: 0.9, none: 0.1 };
    db.prepare(
      `INSERT INTO model_screenings
         (item_id, content_hash, is_ad, has_actionable_steps, topic_id, topic_probabilities,
          topic_confidence, prompt_version, interest_profiles_version, model)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'seeded', 'screening-test')`,
    ).run(
      itemId,
      row.content_hash,
      screening.isAd ?? 0.1,
      screening.actionable ?? 0.8,
      screening.topicId,
      JSON.stringify(probabilities),
      0.8,
    );
  });
}

export function seedJudgment(
  server: TestServer,
  itemId: number,
  topicId: number,
  scores: { fit?: number; actionable?: number } = {},
): void {
  withDb(server, (db) => {
    const row = db.prepare("SELECT content_hash FROM items WHERE id = ?").get(itemId) as { content_hash: string };
    db.prepare(
      `INSERT INTO model_judgments
         (item_id, topic_id, content_hash, interest_fit, actionability, is_ad, reason, highlights,
          prompt_version, interest_profile_version, model)
       VALUES (?, ?, ?, ?, ?, 0, '测试理由', '测试要点', 1, 0, 'scoring-test')`,
    ).run(itemId, topicId, row.content_hash, scores.fit ?? 2, scores.actionable ?? 1);
  });
}

/** 每个测试文件拿自己的临时数据库和临时端口，互不影响。 */
export async function startTestServer(options: StartTestServerOptions = {}): Promise<TestServer> {
  // 调用方给了已有库时不要删它：目录和生命周期由调用方负责。
  const directory = options.dbPath ? null : mkdtempSync(path.join(tmpdir(), "glean-test-"));
  const dbPath = options.dbPath ?? path.join(directory!, "glean.db");
  const db = openDatabase(dbPath);
  const app = createApp({
    db,
    ingestToken: options.ingestToken,
    appPassword: options.appPassword,
    staticRoot: options.staticRoot,
  });
  const web = options.web ?? (async () => new Response("not found", { status: 404 }));
  const modelRunner = options.model ? createModelRunner({ db, ...options.model }) : undefined;
  modelRunner?.start();
  const server = createServer(
    getRequestListener(withResponsePolish(createServerHandler(app, web, options.appPassword))),
  );
  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    dbPath,
    modelRunner,
    async close() {
      // 先停 runner，避免它在等服务器关闭时还往数据库里写。
      await modelRunner?.stop();
      const closed = Promise.withResolvers<void>();
      server.close((error) => (error ? closed.reject(error) : closed.resolve()));
      await closed.promise;
      db.close();
      if (directory !== null) rmSync(directory, { recursive: true, force: true });
    },
  };
}
