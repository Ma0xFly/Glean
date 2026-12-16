import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { runEvaluation } from "../scripts/evaluate.ts";
import { openDatabase } from "../src/server/db.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

const NOW_MS = Date.parse("2026-12-14T00:00:00Z");
const FIRST_SEEN = "2026-01-01T00:00:00.000Z";

/* ------------------------------------------------------------------------- */
/* 临时数据库                                                                */
/* ------------------------------------------------------------------------- */

const ROTATING_SOURCES = ["bilibili", "x", "wechat"] as const;
type SeedSource = (typeof ROTATING_SOURCES)[number];

interface SeedItem {
  title: string;
  publishedAt: string | null;
  verdict: "up" | "down";
  split: "development" | "holdout";
  source?: SeedSource;
}

interface SeededDatabase {
  dbPath: string;
  open(): DatabaseSync;
  cleanup(): void;
}

/** 直接建库、插条目/反馈/标注，不经过 HTTP；评测脚本自己再开一条连接。 */
function seedDatabase(items: readonly SeedItem[], holdoutCount?: number): SeededDatabase {
  const directory = mkdtempSync(path.join(tmpdir(), "glean-evaluate-"));
  const dbPath = path.join(directory, "glean.db");
  const db = openDatabase(dbPath);
  db.prepare("INSERT INTO topics (name, interest_profile, interest_profile_version) VALUES (?, ?, ?)").run(
    "主题",
    "关注可以照着做的具体做法",
    1,
  );
  const insertItem = db.prepare(
    `INSERT INTO items
       (source, collection_method, url, url_normalized, title, content_hash, published_at, first_seen_at)
     VALUES (?, 'keyword', ?, ?, ?, ?, ?, ?)`,
  );
  const insertFeedback = db.prepare("INSERT INTO feedback (item_id, verdict) VALUES (?, ?)");
  const insertAssignment = db.prepare("INSERT INTO label_assignments (feedback_id, split) VALUES (?, ?)");
  for (const [index, item] of items.entries()) {
    const id = `https://example.com/${randomUUID()}`;
    // 默认轮换三个必需信源；需要验证缺源时由用例显式指定 source。
    const source = item.source ?? ROTATING_SOURCES[index % ROTATING_SOURCES.length]!;
    const inserted = insertItem.run(source, id, id, item.title, randomUUID(), item.publishedAt, FIRST_SEEN);
    const itemId = Number(inserted.lastInsertRowid);
    const feedback = insertFeedback.run(itemId, item.verdict);
    insertAssignment.run(Number(feedback.lastInsertRowid), item.split);
  }
  if (holdoutCount !== undefined) {
    db.prepare(
      `INSERT INTO settings (key, value) VALUES ('holdout_evaluation_count', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(String(holdoutCount));
  }
  db.close();
  return {
    dbPath,
    open: () => openDatabase(dbPath),
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
}

function emptyDatabasePath(): { dbPath: string; cleanup(): void } {
  const directory = mkdtempSync(path.join(tmpdir(), "glean-evaluate-"));
  return {
    dbPath: path.join(directory, "glean.db"),
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
}

function readHoldoutCount(dbPath: string): number {
  const db = openDatabase(dbPath);
  try {
    const row = db
      .prepare("SELECT value FROM settings WHERE key = 'holdout_evaluation_count'")
      .get() as { value: string } | undefined;
    return row ? Number(row.value) : 0;
  } finally {
    db.close();
  }
}

/* ------------------------------------------------------------------------- */
/* 假模型网关                                                                */
/* ------------------------------------------------------------------------- */

interface ScreeningRequest {
  model: string;
  state: string;
  questions: {
    is_ad: { type: string; instructions: string };
    has_actionable_steps: { type: string; instructions: string };
    topic: { type: string; instructions: string; criteria: Record<string, string> };
  };
}

interface ChatRequest {
  model: string;
  messages: { role: string; content: string }[];
  response_format: { type: string };
}

interface Gateway {
  baseUrl: string;
  screeningRequests: ScreeningRequest[];
  chatRequests: ChatRequest[];
  close(): Promise<void>;
}

interface GatewayOptions {
  screening?: (body: ScreeningRequest, index: number) => unknown;
  chat?: (body: ChatRequest, index: number) => unknown;
}

function readRequestBody(request: IncomingMessage): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  request.on("error", reject);
  return promise;
}

function sendJson(response: ServerResponse, value: unknown): void {
  const payload = JSON.stringify(value);
  response.writeHead(200, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

async function startGateway(options: GatewayOptions = {}): Promise<Gateway> {
  const screeningRequests: ScreeningRequest[] = [];
  const chatRequests: ChatRequest[] = [];
  const server: Server = createServer((request, response) => {
    void (async () => {
      if (request.method !== "POST") {
        response.writeHead(404).end();
        return;
      }
      const text = await readRequestBody(request);
      let body: unknown;
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        response.writeHead(400).end();
        return;
      }
      if (request.url === "/v1/systemone") {
        const typed = body as ScreeningRequest;
        const index = screeningRequests.push(typed) - 1;
        sendJson(response, (options.screening ?? ((value) => screeningResponse(value)))(typed, index));
        return;
      }
      if (request.url === "/v1/chat/completions") {
        const typed = body as ChatRequest;
        const index = chatRequests.push(typed) - 1;
        sendJson(response, (options.chat ?? (() => chatResponse(0, 0)))(typed, index));
        return;
      }
      response.writeHead(404).end();
    })().catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    screeningRequests,
    chatRequests,
    async close() {
      const closed = Promise.withResolvers<void>();
      server.close((error) => (error ? closed.reject(error) : closed.resolve()));
      server.closeAllConnections();
      await closed.promise;
    },
  };
}

function topicChoice(body: ScreeningRequest): string | undefined {
  return Object.keys(body.questions.topic.criteria).find((key) => key.startsWith("topic:"));
}

/** 从送模型素材里取标题：state 和 user message 都以上一条素材结尾。 */
function materialTitle(text: string): string {
  const marker = "标题：";
  const start = text.lastIndexOf(marker);
  if (start === -1) return "";
  const lineEnd = text.indexOf("\n", start);
  return text.slice(start + marker.length, lineEnd === -1 ? undefined : lineEnd);
}

function screeningResponse(body: ScreeningRequest, isAd = 0.1, choice?: string): unknown {
  const selected = choice ?? topicChoice(body) ?? "none";
  return {
    answers: {
      is_ad: { noul: isAd },
      has_actionable_steps: { noul: 0.2 },
      topic: {
        choice: selected,
        probabilities: { [selected]: 0.9, none: 0.05 },
        confidence: 0.9,
      },
    },
  };
}

function chatResponse(fit: number, actionable: number): unknown {
  return {
    choices: [
      {
        message: {
          content: JSON.stringify({
            fit,
            actionable,
            reason: "测试理由",
            highlights: "测试要点",
            recommendation: "测试推荐语，值得一看。",
          }),
        },
      },
    ],
  };
}

function badChatResponse(): unknown {
  return { choices: [{ message: { content: "这不是 JSON" } }] };
}

const MODELS = {
  screening: "prod-screen",
  scoring: "prod-score",
  baseUrl: "http://127.0.0.1:1",
};

/* ------------------------------------------------------------------------- */
/* 样本构造                                                                  */
/* ------------------------------------------------------------------------- */

function makeItems(
  count: number,
  split: "development" | "holdout",
  titlePrefix: string,
  verdict: (index: number) => "up" | "down",
  publishedAt: (index: number) => string,
): SeedItem[] {
  return Array.from({ length: count }, (_, offset) => {
    const index = offset + 1;
    return {
      title: `${titlePrefix}-${index}`,
      publishedAt: publishedAt(index),
      verdict: verdict(index),
      split,
    };
  });
}

/**
 * 留出集通过用例：7 条高分老条目有 👍；其余 93 条低分新条目里 8–20 有 👍。
 * 排序分前 20 = 7 高分 + 13 条最新低分 → 20 👍；发布时间前 20 = 8–27 → 13 👍。
 */
function passingHoldout(): SeedItem[] {
  const good = makeItems(7, "holdout", "GOOD", () => "up", () => "2020-01-01T00:00:00Z");
  const zero = makeItems(
    93,
    "holdout",
    "ZERO",
    (index) => (index <= 13 ? "up" : "down"),
    (index) => new Date(Date.parse("2026-12-01T00:00:00Z") - (index - 1) * 60_000).toISOString(),
  ).map((item, offset) => ({ ...item, title: `ZERO-${offset + 8}` }));
  return [...good, ...zero];
}

/* ------------------------------------------------------------------------- */
/* 1. 空库                                                                   */
/* ------------------------------------------------------------------------- */

test("空库拒绝运行，写清开发集差 50、留出集差 70", async (t) => {
  const { dbPath, cleanup } = emptyDatabasePath();
  t.after(cleanup);

  const result = await runEvaluation({ split: "holdout", dbPath });

  assert.equal(result.exitCode, 2);
  const text = result.lines.join("\n");
  assert.match(text, /开发集 0\/50，还差 50 条/);
  assert.match(text, /留出集 0\/70，还差 70 条/);
});

/* ------------------------------------------------------------------------- */
/* 2. 开发集不足 50                                                          */
/* ------------------------------------------------------------------------- */

test("开发集 49 条时拒绝，并报告还差 1 条", async (t) => {
  const seeded = seedDatabase([
    ...makeItems(49, "development", "DEV", () => "up", () => "2026-12-01T00:00:00Z"),
    ...makeItems(100, "holdout", "HOLD", () => "down", () => "2026-12-01T00:00:00Z"),
  ]);
  t.after(seeded.cleanup);

  const result = await runEvaluation({ split: "development", dbPath: seeded.dbPath });

  assert.equal(result.exitCode, 2);
  const text = result.lines.join("\n");
  assert.match(text, /开发集 49\/50，还差 1 条/);
  assert.match(text, /留出集 100\/70，还差 0 条/);
});

/* ------------------------------------------------------------------------- */
/* 3. 留出集不足 70                                                          */
/* ------------------------------------------------------------------------- */

test("留出集 69 条时拒绝，并报告还差 1 条", async (t) => {
  const seeded = seedDatabase([
    ...makeItems(50, "development", "DEV", () => "up", () => "2026-12-01T00:00:00Z"),
    ...makeItems(69, "holdout", "HOLD", () => "down", () => "2026-12-01T00:00:00Z"),
  ]);
  t.after(seeded.cleanup);

  const result = await runEvaluation({ split: "holdout", dbPath: seeded.dbPath });

  assert.equal(result.exitCode, 2);
  const text = result.lines.join("\n");
  assert.match(text, /留出集 69\/70，还差 1 条/);
  assert.match(text, /开发集 50\/50，还差 0 条/);
});

/* ------------------------------------------------------------------------- */
/* 4. 留出集验收次数上限                                                     */
/* ------------------------------------------------------------------------- */

test("留出集已验收 3 次时 holdout 拒绝，development 不受影响", async (t) => {
  const gateway = await startGateway({
    chat: (body) => chatResponse(3, 3),
  });
  t.after(() => gateway.close());
  const seeded = seedDatabase(
    [
      ...makeItems(50, "development", "DEV", () => "up", () => "2026-12-01T00:00:00Z"),
      ...makeItems(100, "holdout", "HOLD", () => "down", () => "2026-12-01T00:00:00Z"),
    ],
    3,
  );
  t.after(seeded.cleanup);

  const refused = await runEvaluation({
    split: "holdout",
    dbPath: seeded.dbPath,
    baseUrl: gateway.baseUrl,
    screeningModel: MODELS.screening,
    scoringModel: MODELS.scoring,
    candidateModels: [MODELS.screening],
    nowMs: NOW_MS,
  });
  assert.equal(refused.exitCode, 2);
  assert.match(refused.lines.join("\n"), /拒绝运行：这批留出集已经用于验收 3 次，达到上限。/);

  const development = await runEvaluation({
    split: "development",
    dbPath: seeded.dbPath,
    baseUrl: gateway.baseUrl,
    screeningModel: MODELS.screening,
    scoringModel: MODELS.scoring,
    candidateModels: [MODELS.screening],
    nowMs: NOW_MS,
  });
  assert.equal(development.exitCode, 0);
  assert.match(development.lines.join("\n"), /开发集评测/);
  assert.equal(readHoldoutCount(seeded.dbPath), 3);
});

/* ------------------------------------------------------------------------- */
/* 5. holdout 通过                                                           */
/* ------------------------------------------------------------------------- */

test("holdout 排序分前 20 的 👍 比发布时间多 7 条，通过且计数 +1", async (t) => {
  const gateway = await startGateway({
    chat: (body) => {
      const title = materialTitle(body.messages.find((message) => message.role === "user")?.content ?? "");
      return title.startsWith("GOOD") ? chatResponse(3, 3) : chatResponse(0, 0);
    },
  });
  t.after(() => gateway.close());
  const seeded = seedDatabase([
    ...passingHoldout(),
    ...makeItems(50, "development", "DEV", () => "down", () => "2026-06-01T00:00:00Z"),
  ]);
  t.after(seeded.cleanup);

  const result = await runEvaluation({
    split: "holdout",
    dbPath: seeded.dbPath,
    baseUrl: gateway.baseUrl,
    screeningModel: MODELS.screening,
    scoringModel: MODELS.scoring,
    nowMs: NOW_MS,
  });

  assert.equal(result.exitCode, 0);
  const text = result.lines.join("\n");
  assert.match(
    text,
    /留出集验收：排序分前 20 条 👍 20；发布时间前 20 条 👍 13；差值 7，通过（≥6）。/,
  );
  assert.equal(readHoldoutCount(seeded.dbPath), 1);
});

/* ------------------------------------------------------------------------- */
/* 6. holdout 未通过                                                         */
/* ------------------------------------------------------------------------- */

test("发布时间排序更好时 holdout 未通过，计数仍然 +1", async (t) => {
  const gateway = await startGateway({
    chat: (body) => {
      const title = materialTitle(body.messages.find((message) => message.role === "user")?.content ?? "");
      return title.startsWith("GOOD") ? chatResponse(3, 3) : chatResponse(0, 0);
    },
  });
  t.after(() => gateway.close());
  const good = makeItems(7, "holdout", "GOOD", () => "down", () => "2020-01-01T00:00:00Z");
  const zero = makeItems(
    93,
    "holdout",
    "ZERO",
    (index) => (index <= 20 ? "up" : "down"),
    (index) => new Date(Date.parse("2026-12-01T00:00:00Z") - (index - 1) * 60_000).toISOString(),
  ).map((item, offset) => ({ ...item, title: `ZERO-${offset + 8}` }));
  const seeded = seedDatabase([
    ...good,
    ...zero,
    ...makeItems(50, "development", "DEV", () => "down", () => "2026-06-01T00:00:00Z"),
  ]);
  t.after(seeded.cleanup);

  const result = await runEvaluation({
    split: "holdout",
    dbPath: seeded.dbPath,
    baseUrl: gateway.baseUrl,
    screeningModel: MODELS.screening,
    scoringModel: MODELS.scoring,
    nowMs: NOW_MS,
  });

  assert.equal(result.exitCode, 1);
  const text = result.lines.join("\n");
  assert.match(
    text,
    /留出集验收：排序分前 20 条 👍 13；发布时间前 20 条 👍 20；差值 -7，未通过（<6）。/,
  );
  assert.equal(readHoldoutCount(seeded.dbPath), 1);
});

/* ------------------------------------------------------------------------- */
/* 7. 重跑不重复调用                                                         */
/* ------------------------------------------------------------------------- */

test("同一数据库重跑不再产生模型请求", async (t) => {
  const gateway = await startGateway({
    chat: (body) => {
      const title = materialTitle(body.messages.find((message) => message.role === "user")?.content ?? "");
      return title.startsWith("GOOD") ? chatResponse(3, 3) : chatResponse(0, 0);
    },
  });
  t.after(() => gateway.close());
  const seeded = seedDatabase([
    ...passingHoldout(),
    ...makeItems(50, "development", "DEV", () => "down", () => "2026-06-01T00:00:00Z"),
  ]);
  t.after(seeded.cleanup);

  const options = {
    split: "holdout" as const,
    dbPath: seeded.dbPath,
    baseUrl: gateway.baseUrl,
    screeningModel: MODELS.screening,
    scoringModel: MODELS.scoring,
    nowMs: NOW_MS,
  };
  const first = await runEvaluation(options);
  assert.equal(first.exitCode, 0);
  const screeningCount = gateway.screeningRequests.length;
  const chatCount = gateway.chatRequests.length;

  const second = await runEvaluation(options);

  assert.equal(second.exitCode, 0);
  assert.equal(gateway.screeningRequests.length, screeningCount);
  assert.equal(gateway.chatRequests.length, chatCount);
  assert.equal(readHoldoutCount(seeded.dbPath), 2);
});

/* ------------------------------------------------------------------------- */
/* 8 + 10. development 模式                                                  */
/* ------------------------------------------------------------------------- */

const DEVELOPMENT_ITEMS: SeedItem[] = [
  ...makeItems(5, "development", "AD", () => "down", () => new Date(Date.now() - 2 * 86_400_000).toISOString()),
  ...makeItems(3, "development", "NONE", () => "down", () => new Date(Date.now() - 2 * 86_400_000).toISOString()),
  ...makeItems(20, "development", "HIGH", () => "up", () => new Date(Date.now() - 2 * 86_400_000).toISOString()),
  ...makeItems(31, "development", "LOW", () => "down", () => new Date(Date.now() - 2 * 86_400_000).toISOString()),
];

function developmentGateway(): GatewayOptions {
  return {
    screening: (body) => {
      const title = materialTitle(body.state);
      if (body.model === "model-a" && title.startsWith("AD-")) return screeningResponse(body, 0.9);
      if (body.model === "model-a" && title.startsWith("NONE-")) return screeningResponse(body, 0.1, "none");
      return screeningResponse(body, 0.1);
    },
    chat: (body) => {
      const title = materialTitle(body.messages.find((message) => message.role === "user")?.content ?? "");
      return title.startsWith("HIGH") ? chatResponse(3, 3) : chatResponse(0, 0);
    },
  };
}

test("development 对比两个初筛模型并扫描权重，不增加 holdout 计数", async (t) => {
  const gateway = await startGateway(developmentGateway());
  t.after(() => gateway.close());
  const seeded = seedDatabase([
    ...DEVELOPMENT_ITEMS,
    ...makeItems(100, "holdout", "HOLD", () => "down", () => "2026-06-01T00:00:00Z"),
  ]);
  t.after(seeded.cleanup);

  const result = await runEvaluation({
    split: "development",
    dbPath: seeded.dbPath,
    baseUrl: gateway.baseUrl,
    screeningModel: MODELS.screening,
    scoringModel: MODELS.scoring,
    candidateModels: ["model-a", "model-b"],
    nowMs: NOW_MS,
  });

  assert.equal(result.exitCode, 0);
  const text = result.lines.join("\n");
  assert.match(
    text,
    /初筛模型 model-a：判为广告 5，无主题 3，初筛通过 51（👍 20\/👎 31），未通过 8（👍 0\/👎 8）。/,
  );
  assert.match(
    text,
    /初筛模型 model-b：判为广告 0，无主题 0，初筛通过 59（👍 20\/👎 39），未通过 0（👍 0\/👎 0）。/,
  );
  assert.match(text, /最好的组/);
  assert.match(text, /score_weight 0\.5 \/ half_life_days 3：前 20 条 👍 20/);
  assert.match(text, /按发布时间前 20 条 👍 0/);
  assert.equal(readHoldoutCount(seeded.dbPath), 0);
  assert.doesNotMatch(text, /拒绝运行/);
});

/* ------------------------------------------------------------------------- */
/* 9. 初筛通过但缺 judgment                                                  */
/* ------------------------------------------------------------------------- */

test("初筛通过但打分一直不合规时退出 2 并报告缺多少条", async (t) => {
  const gateway = await startGateway({ chat: () => badChatResponse() });
  t.after(() => gateway.close());
  const seeded = seedDatabase([
    ...makeItems(100, "holdout", "HOLD", (index) => (index <= 50 ? "up" : "down"), () => "2026-12-01T00:00:00Z"),
    ...makeItems(50, "development", "DEV", () => "down", () => "2026-06-01T00:00:00Z"),
  ]);
  t.after(seeded.cleanup);

  const result = await runEvaluation({
    split: "holdout",
    dbPath: seeded.dbPath,
    baseUrl: gateway.baseUrl,
    screeningModel: MODELS.screening,
    scoringModel: MODELS.scoring,
    nowMs: NOW_MS,
  });

  assert.equal(result.exitCode, 2);
  const text = result.lines.join("\n");
  assert.match(text, /100 条/);
  assert.match(text, /缺少打分结果/);
  assert.equal(readHoldoutCount(seeded.dbPath), 1);
});

/* ------------------------------------------------------------------------- */
/* 10. 开发集够、留出集不够：development 也拒绝                              */
/* ------------------------------------------------------------------------- */

test("开发集 59、留出集 40 时 development 也拒绝，不调用模型也不增加计数", async (t) => {
  const gateway = await startGateway({
    screening: (body) => screeningResponse(body, 0.1),
    chat: () => chatResponse(3, 3),
  });
  t.after(() => gateway.close());
  const seeded = seedDatabase([
    ...makeItems(59, "development", "HIGH", () => "up", () => "2026-06-01T00:00:00Z"),
    ...makeItems(40, "holdout", "HOLD", () => "down", () => "2026-06-01T00:00:00Z"),
  ]);
  t.after(seeded.cleanup);

  const result = await runEvaluation({
    split: "development",
    dbPath: seeded.dbPath,
    baseUrl: gateway.baseUrl,
    screeningModel: MODELS.screening,
    scoringModel: MODELS.scoring,
    candidateModels: [MODELS.screening],
    nowMs: NOW_MS,
  });

  assert.equal(result.exitCode, 2);
  const text = result.lines.join("\n");
  assert.match(text, /拒绝运行：标注样本不足/);
  assert.match(text, /开发集 59\/50，还差 0 条/);
  assert.match(text, /留出集 40\/70，还差 30 条/);
  assert.equal(gateway.screeningRequests.length, 0);
  assert.equal(gateway.chatRequests.length, 0);
  assert.equal(readHoldoutCount(seeded.dbPath), 0);
});

/* ------------------------------------------------------------------------- */
/* 11. 三个信源                                                              */
/* ------------------------------------------------------------------------- */

test("标注样本只有 B站时拒绝运行，不调用模型也不增加计数", async (t) => {
  const gateway = await startGateway({
    screening: (body) => screeningResponse(body, 0.1),
    chat: () => chatResponse(3, 3),
  });
  t.after(() => gateway.close());
  const allBilibili = [
    ...makeItems(50, "development", "DEV", () => "up", () => "2026-12-01T00:00:00Z"),
    ...makeItems(100, "holdout", "HOLD", () => "down", () => "2026-12-01T00:00:00Z"),
  ].map((item) => ({ ...item, source: "bilibili" as const }));
  const seeded = seedDatabase(allBilibili);
  t.after(seeded.cleanup);

  for (const split of ["development", "holdout"] as const) {
    const result = await runEvaluation({
      split,
      dbPath: seeded.dbPath,
      baseUrl: gateway.baseUrl,
      screeningModel: MODELS.screening,
      scoringModel: MODELS.scoring,
      candidateModels: [MODELS.screening],
      nowMs: NOW_MS,
    });
    assert.equal(result.exitCode, 2);
    assert.match(
      result.lines.join("\n"),
      /拒绝运行：标注样本缺少信源：X、公众号（B站、X、公众号各至少 1 条）。/,
    );
  }

  assert.equal(gateway.screeningRequests.length, 0);
  assert.equal(gateway.chatRequests.length, 0);
  assert.equal(readHoldoutCount(seeded.dbPath), 0);
});

/* ------------------------------------------------------------------------- */
/* 12. 候选模型隔离                                                          */
/* ------------------------------------------------------------------------- */

test("候选模型只写 candidate：不改条目状态，读层仍用线上初筛，重跑复用", async (t) => {
  const gateway = await startGateway({
    screening: (body) => {
      if (body.model === "candidate-model") {
        const choice = topicChoice(body) ?? "none";
        return {
          answers: {
            is_ad: { noul: 0.95 },
            has_actionable_steps: { noul: 0.1 },
            topic: { choice, probabilities: { [choice]: 0.95, none: 0.05 }, confidence: 0.9 },
          },
        };
      }
      // 线上模型除预置好的那条外都失败，让候选结果成为唯一的“最新初筛”。
      return { answers: {} };
    },
    chat: () => chatResponse(3, 3),
  });
  t.after(() => gateway.close());
  const seeded = seedDatabase([
    ...DEVELOPMENT_ITEMS,
    ...makeItems(100, "holdout", "HOLD", () => "down", () => "2026-06-01T00:00:00Z"),
  ]);
  let server: TestServer | undefined;
  t.after(async () => {
    await server?.close();
    seeded.cleanup();
  });

  // 预先给 AD-1 一条线上初筛：身份和线上模型完全一致，评测不会再调用它。
  const seedDb = openDatabase(seeded.dbPath);
  const seededItem = seedDb.prepare("SELECT id, content_hash FROM items WHERE title = 'AD-1'").get() as {
    id: number;
    content_hash: string;
  };
  seedDb
    .prepare(
      `INSERT INTO model_screenings
         (item_id, content_hash, is_ad, has_actionable_steps, topic_id, topic_probabilities,
          topic_confidence, prompt_version, interest_profiles_version, model, judged_at, purpose)
       VALUES (?, ?, 0.05, 0.2, 1, ?, 0.9, 1, '1:1', ?, '2026-01-01T00:00:00.000Z', 'production')`,
    )
    .run(seededItem.id, seededItem.content_hash, JSON.stringify({ "topic:1": 0.9, none: 0.1 }), MODELS.screening);
  seedDb.close();

  const options = {
    split: "development" as const,
    dbPath: seeded.dbPath,
    baseUrl: gateway.baseUrl,
    screeningModel: MODELS.screening,
    scoringModel: MODELS.scoring,
    candidateModels: ["candidate-model"],
    nowMs: NOW_MS,
  };
  const first = await runEvaluation(options);
  assert.equal(first.exitCode, 2);
  assert.match(first.lines.join("\n"), /缺少初筛结果/);

  const db = openDatabase(seeded.dbPath);
  try {
    const purposes = (
      db
        .prepare("SELECT purpose, COUNT(*) AS count FROM model_screenings GROUP BY purpose ORDER BY purpose")
        .all() as { purpose: string; count: number }[]
    ).map((row) => ({ purpose: row.purpose, count: row.count }));
    assert.deepEqual(purposes, [
      { purpose: "candidate", count: 59 },
      { purpose: "production", count: 1 },
    ]);
    const seededStatus = db.prepare("SELECT model_status FROM items WHERE id = ?").get(seededItem.id) as {
      model_status: string;
    };
    const otherStatus = db.prepare("SELECT model_status FROM items WHERE title = 'AD-2'").get() as {
      model_status: string;
    };
    assert.equal(seededStatus.model_status, "done");
    assert.equal(otherStatus.model_status, "pending");
    // 去掉样本反馈，让这条回到情报；如果读层误用了候选模型的广告结论，它会被排除。
    db.prepare("DELETE FROM feedback WHERE item_id = ?").run(seededItem.id);
  } finally {
    db.close();
  }

  server = await startTestServer({ dbPath: seeded.dbPath });
  const detailResponse = await fetch(`${server.baseUrl}/api/items/${seededItem.id}`);
  assert.equal(detailResponse.status, 200);
  const detail = (await detailResponse.json()) as {
    item: { screening: { isAd: number; model: string } | null };
  };
  assert.equal(detail.item.screening?.model, MODELS.screening);
  assert.equal(detail.item.screening?.isAd, 0.05);

  const feedResponse = await fetch(`${server.baseUrl}/api/feed`);
  const feed = (await feedResponse.json()) as { items: { id: number }[] };
  assert.ok(feed.items.some((entry) => entry.id === seededItem.id));

  const candidateCalls = () => gateway.screeningRequests.filter((request) => request.model === "candidate-model").length;
  assert.equal(candidateCalls(), 59);
  const second = await runEvaluation(options);
  assert.equal(second.exitCode, 2);
  assert.equal(candidateCalls(), 59);
  assert.equal(readHoldoutCount(seeded.dbPath), 0);
});

/* ------------------------------------------------------------------------- */
/* 13. 打分提示词版本（原 model.test 的直接 scoreItem 用例）                  */
/* ------------------------------------------------------------------------- */

test("开发集重跑：只有打分提示词版本变化才新增 chat 调用", async (t) => {
  const gateway = await startGateway(developmentGateway());
  const seeded = seedDatabase([
    ...DEVELOPMENT_ITEMS,
    ...makeItems(100, "holdout", "HOLD", () => "down", () => "2026-06-01T00:00:00Z"),
  ]);
  let server: TestServer | undefined;
  t.after(async () => {
    await server?.close();
    await gateway.close();
    seeded.cleanup();
  });

  const options = {
    split: "development" as const,
    dbPath: seeded.dbPath,
    baseUrl: gateway.baseUrl,
    screeningModel: MODELS.screening,
    scoringModel: MODELS.scoring,
    candidateModels: [MODELS.screening],
    nowMs: NOW_MS,
  };
  const first = await runEvaluation(options);
  assert.equal(first.exitCode, 0);
  const firstScreening = gateway.screeningRequests.length;
  const firstChat = gateway.chatRequests.length;
  assert.equal(firstScreening, 59);
  assert.equal(firstChat, 59);

  // 候选与线上模型同身份：候选先写一行，线上调用把它升级为 production，没有第二次请求。
  const firstDb = openDatabase(seeded.dbPath);
  try {
    const purposes = (
      firstDb
        .prepare("SELECT purpose, COUNT(*) AS count FROM model_screenings GROUP BY purpose")
        .all() as { purpose: string; count: number }[]
    ).map((row) => ({ purpose: row.purpose, count: row.count }));
    assert.deepEqual(purposes, [{ purpose: "production", count: 59 }]);
  } finally {
    firstDb.close();
  }

  server = await startTestServer({ dbPath: seeded.dbPath });
  const putResponse = await fetch(`${server.baseUrl}/api/admin/model-settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scoringPrompt: "新的打分提示词：只输出 JSON。" }),
  });
  assert.equal(putResponse.status, 200);
  const settings = (await putResponse.json()) as { scoringPromptVersion: number };
  assert.equal(settings.scoringPromptVersion, 3);

  const second = await runEvaluation(options);
  assert.equal(second.exitCode, 0);
  // 初筛身份没变，不重复调用；打分完整身份变了，59 条全部重打分。
  assert.equal(gateway.screeningRequests.length, firstScreening);
  assert.equal(gateway.chatRequests.length, firstChat * 2);
  assert.match(gateway.chatRequests[firstChat]!.messages[0]!.content, /新的打分提示词/);

  const db = openDatabase(seeded.dbPath);
  try {
    const versions = db
      .prepare(
        `SELECT prompt_version, COUNT(*) AS count FROM model_judgments
         GROUP BY prompt_version ORDER BY prompt_version`,
      )
      .all() as { prompt_version: number; count: number }[];
    assert.deepEqual(
      versions.map((row) => ({ prompt_version: row.prompt_version, count: row.count })),
      [
        { prompt_version: 2, count: 59 },
        { prompt_version: 3, count: 59 },
      ],
    );
  } finally {
    db.close();
  }

  const third = await runEvaluation(options);
  assert.equal(third.exitCode, 0);
  assert.equal(gateway.screeningRequests.length, firstScreening);
  assert.equal(gateway.chatRequests.length, firstChat * 2);
  assert.equal(readHoldoutCount(seeded.dbPath), 0);
});
