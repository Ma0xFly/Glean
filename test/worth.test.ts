import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { RECOMMENDATION_SYSTEM_PROMPT, type ModelRunnerOptions } from "../src/server/model.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

const TOKEN = "worth-test-token";
const DAY_MS = 86_400_000;

interface JsonResult<T> {
  status: number;
  body: T;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<JsonResult<T>> {
  const response = await fetch(url, init);
  return { status: response.status, body: (await response.json()) as T };
}

async function adminJson<T>(server: TestServer, method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${server.baseUrl}/api/admin${path}`, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(response.ok, `${method} ${path} 返回 ${response.status}: ${await response.clone().text()}`);
  return (await response.json()) as T;
}

async function putSettings(
  server: TestServer,
  body: Record<string, unknown>,
): Promise<JsonResult<Record<string, unknown>>> {
  return requestJson(`${server.baseUrl}/api/admin/model-settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function push(
  server: TestServer,
  source: string,
  items: Record<string, unknown>[],
): Promise<JsonResult<{ inserted: number; results: { id: number | null }[] }>> {
  return requestJson(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ source, items }),
  });
}

async function createTopic(server: TestServer, name: string): Promise<number> {
  return (await adminJson<{ id: number }>(server, "POST", "/topics", { name })).id;
}

async function createTag(server: TestServer, topicId: number, name: string): Promise<number> {
  return (await adminJson<{ id: number }>(server, "POST", "/tags", { topicId, name })).id;
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { title: "标题", url: `https://example.com/${randomUUID()}`, ...overrides };
}

function pushedId(pushed: JsonResult<{ results: { id: number | null }[] }>, index = 0): number {
  const id = pushed.body.results[index]?.id;
  assert.equal(typeof id, "number");
  return id!;
}

interface FeedItemPayload {
  id: number;
  title: string;
  feedback?: { verdict: "up" | "down"; reason: string | null } | null;
  topicId: number | null;
  topicName: string | null;
  score: number;
  rejectionReason?: string;
  rejectionDetail?: string | null;
  modelRejected?: boolean;
}

interface FeedPayload {
  items: FeedItemPayload[];
}

interface DetailPayload {
  item: FeedItemPayload & {
    screening: {
      isAd: number;
      hasActionableSteps: number;
      topicId: number | null;
      topicName: string | null;
      topicProbabilities: Record<string, number>;
      topicConfidence: number;
      promptVersion: number;
      interestProfilesVersion: string;
      model: string;
    } | null;
    judgment: {
      interestFit: number;
      actionability: number;
      reason: string;
      highlights: string | null;
      promptVersion: number;
      model: string;
    } | null;
    threshold: { isAdMax: number; fitMin: number; actionableMin: number; passed: boolean };
  };
}

async function feed(server: TestServer, query = ""): Promise<FeedItemPayload[]> {
  const response = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed${query}`);
  assert.equal(response.status, 200);
  return response.body.items;
}

async function worth(server: TestServer, query = ""): Promise<FeedItemPayload[]> {
  return feed(server, `?view=liked${query ? `&${query}` : ""}`);
}

async function rejected(server: TestServer, query = ""): Promise<FeedItemPayload[]> {
  return feed(server, `?view=rejected${query ? `&${query}` : ""}`);
}

async function detail(server: TestServer, itemId: number): Promise<DetailPayload["item"]> {
  const response = await requestJson<DetailPayload>(`${server.baseUrl}/api/items/${itemId}`);
  assert.equal(response.status, 200);
  return response.body.item;
}

async function feedback(server: TestServer, itemId: number, verdict: "up" | "down"): Promise<void> {
  const response = await requestJson(`${server.baseUrl}/api/items/${itemId}/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ verdict }),
  });
  assert.equal(response.status, 200);
}

function withDb<T>(server: TestServer, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(server.dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return work(db);
  } finally {
    db.close();
  }
}

interface SeededScreening {
  isAd?: number;
  actionable?: number;
  topicId: number | null;
}

/** 直接造模型结论，用来测“读取时按当前设置解释”，不经过 runner。 */
function seedScreening(server: TestServer, itemId: number, screening: SeededScreening): void {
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

function seedJudgment(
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

test("修改达标线后值得读和落选立即变化，不需要重判", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  const pushed = await push(server, "bilibili", [item({ title: "刚好达标", tagIds: [tagId] })]);
  const itemId = pushedId(pushed);
  seedScreening(server, itemId, { topicId });
  seedJudgment(server, itemId, topicId, { fit: 2, actionable: 1 });

  assert.deepEqual(
    (await worth(server)).map((entry) => entry.title),
    ["刚好达标"],
  );
  assert.deepEqual(await rejected(server), []);

  const raised = await putSettings(server, { fitMin: 3 });
  assert.equal(raised.status, 200);
  assert.deepEqual(await worth(server), []);
  const below = await rejected(server);
  assert.deepEqual(below.map((entry) => entry.title), ["刚好达标"]);
  assert.equal(below[0]!.rejectionReason, "below_threshold");
  assert.equal(below[0]!.rejectionDetail, "贴合兴趣 2 < 3");

  const restored = await putSettings(server, { fitMin: 2 });
  assert.equal(restored.status, 200);
  assert.deepEqual(
    (await worth(server)).map((entry) => entry.title),
    ["刚好达标"],
  );
  assert.deepEqual(await rejected(server), []);
});

test("广告阈值修改后，无打分的条目从落选回到新料等待打分", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  const pushed = await push(server, "x", [item({ title: "边缘广告", tagIds: [tagId] })]);
  const itemId = pushedId(pushed);
  seedScreening(server, itemId, { topicId, isAd: 0.6 });

  assert.deepEqual(await feed(server), []);
  const rejectedItems = await rejected(server);
  assert.equal(rejectedItems[0]!.rejectionDetail, "广告概率 0.6");

  const relaxed = await putSettings(server, { isAdMax: 0.7 });
  assert.equal(relaxed.status, 200);
  assert.deepEqual(
    (await feed(server)).map((entry) => entry.title),
    ["边缘广告"],
  );
  assert.deepEqual(await rejected(server), []);
});

test("修改排序权重后值得读的顺序立即变化", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  const pushed = await push(server, "bilibili", [
    item({ title: "高分老帖", publishedAt: "2025-01-01T00:00:00Z", tagIds: [tagId] }),
    item({ title: "低分新帖", publishedAt: new Date().toISOString(), tagIds: [tagId] }),
  ]);
  const oldHigh = pushedId(pushed, 0);
  const newLow = pushedId(pushed, 1);
  seedScreening(server, oldHigh, { topicId });
  seedScreening(server, newLow, { topicId });
  seedJudgment(server, oldHigh, topicId, { fit: 3, actionable: 3 });
  seedJudgment(server, newLow, topicId, { fit: 2, actionable: 1 });

  let response = await putSettings(server, { scoreWeight: 1, freshnessWeight: 0 });
  assert.equal(response.status, 200);
  assert.deepEqual(
    (await worth(server)).map((entry) => entry.title),
    ["高分老帖", "低分新帖"],
  );

  response = await putSettings(server, { scoreWeight: 0, freshnessWeight: 1 });
  assert.equal(response.status, 200);
  assert.deepEqual(
    (await worth(server)).map((entry) => entry.title),
    ["低分新帖", "高分老帖"],
  );

  response = await putSettings(server, { scoreWeight: 0.7, freshnessWeight: 0.3 });
  assert.equal(response.status, 200);
  assert.deepEqual(
    (await worth(server)).map((entry) => entry.title),
    ["高分老帖", "低分新帖"],
  );
});

test("排序分公式、同分按发布时间和 id、未知时间按入库时间", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  const published = new Date(Date.now() - 7 * DAY_MS).toISOString();
  const pushed = await push(server, "bilibili", [
    item({ title: "七日前", publishedAt: published, tagIds: [tagId] }),
    item({ title: "同分旧推", publishedAt: "2025-06-01T00:00:00Z", tagIds: [tagId] }),
    item({ title: "同分后推", publishedAt: "2025-06-01T00:00:00Z", tagIds: [tagId] }),
    item({ title: "时间未知", tagIds: [tagId] }),
  ]);
  const sevenDays = pushedId(pushed, 0);
  const tieOld = pushedId(pushed, 1);
  const tieNew = pushedId(pushed, 2);
  const unknown = pushedId(pushed, 3);
  for (const itemId of [sevenDays, tieOld, tieNew, unknown]) {
    seedScreening(server, itemId, { topicId });
    seedJudgment(server, itemId, topicId, { fit: 2, actionable: 1 });
  }

  const items = await worth(server);
  const seven = items.find((entry) => entry.id === sevenDays)!;
  const expected = 0.7 * (3 / 6) + 0.3 * Math.exp(-7 / 14);
  assert.ok(Math.abs(seven.score - expected) < 1e-6, `score=${seven.score}, expected=${expected}`);

  const tied = items.filter((entry) => entry.id === tieOld || entry.id === tieNew);
  assert.deepEqual(
    tied.map((entry) => entry.id),
    [tieNew, tieOld],
  );
  assert.equal(tied[0]!.score, tied[1]!.score);

  // 未知发布时间的新鲜度按入库时间，远高于一年前的帖子；同分时新版在前。
  const unknownEntry = items.find((entry) => entry.id === unknown)!;
  assert.ok(unknownEntry.score > tied[0]!.score);
  assert.equal(items[0]!.id, unknown);
});

test("多主题条目只出现一次：没有初筛归第一个主题，有初筛归初筛主题", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicA = await createTopic(server, "主题 A");
  const topicB = await createTopic(server, "主题 B");
  const tagA = await createTag(server, topicA, "标签 A");
  const tagB = await createTag(server, topicB, "标签 B");
  const pushed = await push(server, "bilibili", [
    item({ title: "跨主题", tagIds: [tagA, tagB] }),
  ]);
  const itemId = pushedId(pushed);

  const all = await feed(server);
  assert.equal(all.length, 1);
  assert.equal(all[0]!.topicId, topicA);
  assert.equal(all[0]!.topicName, "主题 A");
  assert.deepEqual(
    (await feed(server, `?topicId=${topicA}`)).map((entry) => entry.title),
    ["跨主题"],
  );
  assert.deepEqual(await feed(server, `?topicId=${topicB}`), []);

  seedScreening(server, itemId, { topicId: topicB });
  const afterScreening = await feed(server);
  assert.equal(afterScreening.length, 1);
  assert.equal(afterScreening[0]!.topicId, topicB);
  assert.equal(afterScreening[0]!.topicName, "主题 B");
  assert.deepEqual(await feed(server, `?topicId=${topicA}`), []);
  assert.deepEqual(
    (await feed(server, `?topicId=${topicB}`)).map((entry) => entry.title),
    ["跨主题"],
  );
});

interface Gateway {
  baseUrl: string;
  screeningRequests: number;
  chatRequests: number;
  close(): Promise<void>;
}

/** 只回合规结果的最小假网关；用来验证新提示词版本确实写进新初筛行。 */
async function startGateway(): Promise<Gateway> {
  const gateway: Gateway = {
    baseUrl: "",
    screeningRequests: 0,
    chatRequests: 0,
    close: async () => {},
  };
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      questions?: { topic?: { criteria?: Record<string, string> } };
      messages?: { role: string; content: string }[];
    };
    response.writeHead(200, { "Content-Type": "application/json" });
    if (request.url === "/v1/systemone") {
      gateway.screeningRequests += 1;
      const choice = Object.keys(body.questions?.topic?.criteria ?? {}).find((key) => key.startsWith("topic:")) ?? "none";
      response.end(
        JSON.stringify({
          answers: {
            is_ad: { type: "noul", noul: 0.1 },
            has_actionable_steps: { type: "noul", noul: 0.8 },
            topic: { type: "choice", choice, probabilities: { [choice]: 0.9, none: 0.1 }, confidence: 0.8 },
          },
        }),
      );
      return;
    }
    if (body.messages?.[0]?.content === RECOMMENDATION_SYSTEM_PROMPT) {
      response.end(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ recommendation: "推荐理由" }) } }],
        }),
      );
      return;
    }
    gateway.chatRequests += 1;
    response.end(
      JSON.stringify({
        choices: [
          { message: { content: JSON.stringify({ fit: 2, actionable: 1, reason: "理由", highlights: "要点" }) } },
        ],
      }),
    );
  });
  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  gateway.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  gateway.close = async () => {
    const closed = Promise.withResolvers<void>();
    server.close((error) => (error ? closed.reject(error) : closed.resolve()));
    await closed.promise;
  };
  return gateway;
}

test("每次带提示词保存都升版本，新条目初筛行记录新版本", async (t) => {
  const gateway = await startGateway();
  const model: Omit<ModelRunnerOptions, "db"> = {
    baseUrl: gateway.baseUrl,
    screeningModel: "screening-model",
    scoringModel: "scoring-model",
    pollIntervalMs: 60_000,
    retryBaseMs: 0,
  };
  const server = await startTestServer({ ingestToken: TOKEN, model });
  t.after(async () => {
    await server.close();
    await gateway.close();
  });

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  const first = await push(server, "bilibili", [item({ title: "旧条目", tagIds: [tagId] })]);
  const firstId = pushedId(first);
  await server.modelRunner!.tick();
  assert.equal(gateway.screeningRequests, 1);
  assert.equal(gateway.chatRequests, 1);

  let settings = await putSettings(server, { screeningPrompt: "新的初筛提示词" });
  assert.equal(settings.status, 200);
  assert.equal(settings.body.screeningPromptVersion, 2);
  assert.equal(settings.body.scoringPromptVersion, 1);

  settings = await putSettings(server, { screeningPrompt: "新的初筛提示词" });
  assert.equal(settings.body.screeningPromptVersion, 3);

  settings = await putSettings(server, { scoringPrompt: "新的打分提示词" });
  assert.equal(settings.body.screeningPromptVersion, 3);
  assert.equal(settings.body.scoringPromptVersion, 2);

  const second = await push(server, "bilibili", [item({ title: "新条目", tagIds: [tagId] })]);
  const secondId = pushedId(second);
  await server.modelRunner!.tick();
  assert.equal(gateway.screeningRequests, 2);

  const versions = withDb(server, (db) =>
    Object.fromEntries(
      (
        db
          .prepare("SELECT item_id, prompt_version FROM model_screenings WHERE item_id IN (?, ?)")
          .all(firstId, secondId) as { item_id: number; prompt_version: number }[]
      ).map((row) => [row.item_id, row.prompt_version]),
    ),
  );
  assert.deepEqual(versions, { [firstId]: 1, [secondId]: 3 });

  // 修改达标线只影响读取；不带提示词的保存不升版本，也不会产生新的初筛或打分调用。
  const raised = await putSettings(server, { fitMin: 3 });
  assert.equal(raised.status, 200);
  assert.equal(raised.body.screeningPromptVersion, 3);
  assert.equal(raised.body.scoringPromptVersion, 2);
  await server.modelRunner!.tick();
  assert.equal(gateway.screeningRequests, 2);
  assert.equal(gateway.chatRequests, 2);
  assert.deepEqual(await worth(server), []);
  assert.deepEqual(
    (await rejected(server)).map((entry) => [entry.title, entry.rejectionDetail]),
    [
      ["新条目", "贴合兴趣 2 < 3"],
      ["旧条目", "贴合兴趣 2 < 3"],
    ],
  );
});

test("详情返回初筛三项、评分、理由、要点、当前阈值和 score", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  const pushed = await push(server, "bilibili", [
    item({ title: "详情", publishedAt: "2026-06-01T00:00:00Z", tagIds: [tagId] }),
  ]);
  const itemId = pushedId(pushed);
  seedScreening(server, itemId, { topicId, isAd: 0.12, actionable: 0.8 });
  seedJudgment(server, itemId, topicId, { fit: 3, actionable: 2 });

  const body = await detail(server, itemId);
  assert.equal(body.screening?.isAd, 0.12);
  assert.equal(body.screening?.hasActionableSteps, 0.8);
  assert.equal(body.screening?.topicId, topicId);
  assert.equal(body.judgment?.interestFit, 3);
  assert.equal(body.judgment?.actionability, 2);
  assert.equal(body.judgment?.reason, "测试理由");
  assert.equal(body.judgment?.highlights, "测试要点");
  assert.deepEqual(body.threshold, { isAdMax: 0.5, fitMin: 2, actionableMin: 1, passed: true });
  assert.ok(body.score > 0 && body.score <= 1);
  assert.equal(body.topicId, topicId);
  assert.equal(body.topicName, "主题");
});

test("值得读包含 👍 但没判断的条目（score=0），不包含 👎", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  const pushed = await push(server, "bilibili", [
    item({ title: "达标的没有反馈", publishedAt: "2026-01-01T00:00:00Z", tagIds: [tagId] }),
    item({ title: "只点了赞", publishedAt: "2026-06-01T00:00:00Z", tagIds: [tagId] }),
    item({ title: "点过没用", publishedAt: "2026-07-01T00:00:00Z", tagIds: [tagId] }),
  ]);
  const passed = pushedId(pushed, 0);
  const liked = pushedId(pushed, 1);
  const disliked = pushedId(pushed, 2);
  seedScreening(server, passed, { topicId });
  seedJudgment(server, passed, topicId, { fit: 3, actionable: 3 });
  await feedback(server, liked, "up");
  await feedback(server, disliked, "down");

  const items = await worth(server);
  assert.deepEqual(
    items.map((entry) => entry.title),
    ["达标的没有反馈", "只点了赞"],
  );
  assert.equal(items[0]!.score > 0, true);
  assert.equal(items[0]!.feedback, null);
  assert.equal(items[1]!.score, 0);
  assert.deepEqual(items[1]!.feedback?.verdict, "up");
  assert.deepEqual(
    (await rejected(server)).map((entry) => [entry.title, entry.rejectionReason]),
    [["点过没用", "disliked"]],
  );
});

test("模型设置接口校验越界值、权重和、空提示词并返回 {error,message}", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const initial = await requestJson<Record<string, unknown>>(`${server.baseUrl}/api/admin/model-settings`);
  assert.equal(initial.status, 200);
  assert.equal(initial.body.isAdMax, 0.5);
  assert.equal(initial.body.fitMin, 2);
  assert.equal(initial.body.actionableMin, 1);
  assert.equal(initial.body.scoreWeight, 0.7);
  assert.equal(initial.body.freshnessWeight, 0.3);
  assert.equal(initial.body.freshnessHalfLifeDays, 14);
  assert.equal(initial.body.screeningPromptVersion, 1);

  const badCases: Record<string, unknown>[] = [
    { isAdMax: 1.5 },
    { fitMin: 1.5 },
    { actionableMin: 4 },
    { freshnessHalfLifeDays: 0 },
    { scoreWeight: 0.8, freshnessWeight: 0.3 },
    { screeningPrompt: "   " },
    { scoringPrompt: "" },
    { unknownKey: true },
  ];
  for (const body of badCases) {
    const response = await putSettings(server, body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(typeof response.body.error, "string");
    assert.equal(typeof response.body.message, "string");
  }

  const valid = await putSettings(server, { fitMin: 3, actionableMin: 2 });
  assert.equal(valid.status, 200);
  assert.equal(valid.body.fitMin, 3);
  assert.equal(valid.body.actionableMin, 2);

  // 后台页面 loader 走同一个读取函数，保存后经同一接口读回就是新值。
  const loaded = await requestJson<Record<string, unknown>>(`${server.baseUrl}/api/admin/model-settings`);
  assert.equal(loaded.status, 200);
  assert.equal(loaded.body.fitMin, 3);
  assert.equal(loaded.body.actionableMin, 2);
});
