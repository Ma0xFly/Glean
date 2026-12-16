import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { ModelRunnerOptions } from "../src/server/model.ts";
import { seedJudgment, seedScreening, setFirstSeenAt, startTestServer, withDb, type TestServer } from "./helpers.ts";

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
  firstSeenAt: string;
  feedback?: { verdict: "up" | "down"; reason: string | null } | null;
  topicId: number | null;
  topicName: string | null;
  score: number | null;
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

test("修改达标线后精选和落选立即变化，不需要重判", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  const pushed = await push(server, "bilibili", [item({ title: "刚好达标", tagIds: [tagId] })]);
  const itemId = pushedId(pushed);
  seedScreening(server, itemId, { topicId });
  // 排序分要高于精选门槛，才能验证达标线变化会把条目从精选移到落选。
  seedJudgment(server, itemId, topicId, { fit: 2, actionable: 3 });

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

test("广告阈值修改后，无打分的条目从落选回到情报等待打分", async (t) => {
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

test("修改排序权重后精选的顺序立即变化", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  const pushed = await push(server, "bilibili", [
    item({ title: "高分老帖", publishedAt: new Date(Date.now() - 18 * DAY_MS).toISOString(), tagIds: [tagId] }),
    item({ title: "低分新帖", publishedAt: new Date().toISOString(), tagIds: [tagId] }),
  ]);
  const oldHigh = pushedId(pushed, 0);
  const newLow = pushedId(pushed, 1);
  seedScreening(server, oldHigh, { topicId });
  seedScreening(server, newLow, { topicId });
  seedJudgment(server, oldHigh, topicId, { fit: 3, actionable: 3 });
  seedJudgment(server, newLow, topicId, { fit: 2, actionable: 1 });

  let response = await putSettings(server, { scoreWeight: 1, freshnessWeight: 0, pickMinScore: 0 });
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

test("精选按北京采集日期倒序分组，组内按排序分、发布时间和 id 排序", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  const configured = await putSettings(server, { scoreWeight: 1, freshnessWeight: 0, pickMinScore: 50 });
  assert.equal(configured.status, 200);

  const pushed = await push(server, "bilibili", [
    item({ title: "前一天采集", publishedAt: "2026-12-20T00:00:00Z", tagIds: [tagId] }),
    item({ title: "当天低分", publishedAt: "2026-12-20T00:00:00Z", tagIds: [tagId] }),
    item({ title: "当天高分旧发布", publishedAt: "2026-12-01T00:00:00Z", tagIds: [tagId] }),
    item({ title: "当天高分新发布", publishedAt: "2026-12-05T00:00:00Z", tagIds: [tagId] }),
    item({ title: "当天高分未知发布", tagIds: [tagId] }),
    item({ title: "同日同时先推", publishedAt: "2026-12-05T00:00:00Z", tagIds: [tagId] }),
    item({ title: "同日同时后推", publishedAt: "2026-12-05T00:00:00Z", tagIds: [tagId] }),
  ]);
  const ids = [0, 1, 2, 3, 4, 5, 6].map((index) => pushedId(pushed, index));
  for (const [index, id] of ids.entries()) {
    seedScreening(server, id, { topicId });
    const low = index === 1;
    seedJudgment(server, id, topicId, low ? { fit: 2, actionable: 1 } : { fit: 3, actionable: 3 });
  }
  const seenAt = [
    "2026-12-13T15:30:00.000Z", // 北京 12-13 23:30
    "2026-12-13T16:30:00.000Z", // 以下均为北京 12-14
    "2026-12-14T01:00:00.000Z",
    "2026-12-14T02:00:00.000Z",
    "2026-12-14T03:00:00.000Z",
    "2026-12-14T04:00:00.000Z",
    "2026-12-14T05:00:00.000Z",
  ];
  setFirstSeenAt(
    server,
    ids.map((id, index) => ({ id, firstSeenAt: seenAt[index]! })),
  );

  const items = await worth(server);
  assert.deepEqual(
    items.map((entry) => entry.title),
    [
      "同日同时后推",
      "同日同时先推",
      "当天高分新发布",
      "当天高分旧发布",
      "当天高分未知发布",
      "当天低分",
      "前一天采集",
    ],
  );
  assert.equal(items[0]!.firstSeenAt, "2026-12-14T05:00:00.000Z");
  assert.equal(items.at(-1)!.firstSeenAt, "2026-12-13T15:30:00.000Z");
});

test("排序分公式、同分按发布时间和 id、未知时间按入库时间", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  const lowered = await putSettings(server, { pickMinScore: 0 });
  assert.equal(lowered.status, 200);
  const published = new Date(Date.now() - 7 * DAY_MS).toISOString();
  // 两条同分样本必须用同一个发布时间，否则两次 Date.now() 差几毫秒会让分数在 1e-10 级别不等、偶发挂断言。
  const tiePublished = new Date(Date.now() - 15 * DAY_MS).toISOString();
  const pushed = await push(server, "bilibili", [
    item({ title: "七日前", publishedAt: published, tagIds: [tagId] }),
    item({ title: "同分旧推", publishedAt: tiePublished, tagIds: [tagId] }),
    item({ title: "同分后推", publishedAt: tiePublished, tagIds: [tagId] }),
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
  assert.ok(seven.score !== null);
  // 排序分的时间基准按小时取整（让同一小时内的响应字节稳定、ETag 能命中 304），
  // 与这里用「正好 7 天」算的期望最多差 1 小时的衰减量（约 5e-4），容差放到 2e-3。
  assert.ok(Math.abs(seven.score - expected) < 2e-3, `score=${seven.score}, expected=${expected}`);

  const tied = items.filter((entry) => entry.id === tieOld || entry.id === tieNew);
  assert.deepEqual(
    tied.map((entry) => entry.id),
    [tieNew, tieOld],
  );
  assert.equal(tied[0]!.score, tied[1]!.score);

  // 未知发布时间的新鲜度按入库时间，远高于旧帖；同分时新版在前。
  const unknownEntry = items.find((entry) => entry.id === unknown)!;
  assert.ok(unknownEntry.score !== null && tied[0]!.score !== null);
  assert.ok(unknownEntry.score > tied[0]!.score);
  assert.equal(items[0]!.id, unknown);
});

test("精选门槛按百分制四舍五入：75 分进入、74 分不进入；反馈和改门槛立即生效", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  const configured = await putSettings(server, { scoreWeight: 0.5, freshnessWeight: 0.5, pickMinScore: 75 });
  assert.equal(configured.status, 200);

  // 权重各半、满分两项相加为 6 时：score = 0.5 + 0.5 × exp(−days/14)，反推 75 / 74 分对应的发布天数。
  const now = Date.now();
  const publishedAtFor = (score: number): string =>
    new Date(now - (-14 * Math.log((score - 0.5) / 0.5)) * DAY_MS).toISOString();

  const pushed = await push(server, "bilibili", [
    item({ title: "七十五分", publishedAt: publishedAtFor(0.75), tagIds: [tagId] }),
    item({ title: "七十四分", publishedAt: publishedAtFor(0.74), tagIds: [tagId] }),
    item({ title: "低分点赞", tagIds: [tagId] }),
    item({ title: "点过踩", tagIds: [tagId] }),
  ]);
  const seventyFive = pushedId(pushed, 0);
  const seventyFour = pushedId(pushed, 1);
  const lowLiked = pushedId(pushed, 2);
  const disliked = pushedId(pushed, 3);

  for (const [id, fit, actionable] of [
    [seventyFive, 3, 3],
    [seventyFour, 3, 3],
    [lowLiked, 0, 0],
  ] as const) {
    seedScreening(server, id, { topicId });
    seedJudgment(server, id, topicId, { fit, actionable });
  }
  await feedback(server, lowLiked, "up");
  await feedback(server, disliked, "down");

  const liked = await worth(server);
  assert.deepEqual(
    liked.map((entry) => entry.title),
    ["七十五分", "低分点赞"],
  );
  assert.equal(Math.round(liked[0]!.score! * 100), 75, "卡片口径下刚好 75 分进入精选");

  const freshTitles = (await feed(server)).map((entry) => entry.title);
  assert.deepEqual(freshTitles.sort(), ["七十五分", "七十四分"].sort());
  assert.deepEqual(
    (await rejected(server)).map((entry) => [entry.title, entry.rejectionReason]),
    [["点过踩", "disliked"]],
  );
  assert.equal((await detail(server, lowLiked)).rejectionReason, null);
  assert.equal((await detail(server, disliked)).rejectionReason, "disliked");

  // 门槛 74：74 分立即进入；门槛 76：75 分立即退出，但 👍 的低分条目仍留在精选。
  const lowered = await putSettings(server, { pickMinScore: 74 });
  assert.equal(lowered.status, 200);
  assert.deepEqual(
    (await worth(server)).map((entry) => entry.title),
    ["七十五分", "七十四分", "低分点赞"],
  );
  const raised = await putSettings(server, { pickMinScore: 76 });
  assert.equal(raised.status, 200);
  assert.deepEqual(
    (await worth(server)).map((entry) => entry.title),
    ["低分点赞"],
  );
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
    gateway.chatRequests += 1;
    response.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                fit: 2,
                actionable: 1,
                reason: "理由",
                highlights: "要点",
                recommendation: "推荐理由",
              }),
            },
          },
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
  assert.equal(settings.body.scoringPromptVersion, 2);

  settings = await putSettings(server, { screeningPrompt: "新的初筛提示词" });
  assert.equal(settings.body.screeningPromptVersion, 3);

  settings = await putSettings(server, { scoringPrompt: "新的打分提示词" });
  assert.equal(settings.body.screeningPromptVersion, 3);
  assert.equal(settings.body.scoringPromptVersion, 3);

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
  assert.equal(raised.body.scoringPromptVersion, 3);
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

  // 改精选门槛只影响读取，不升提示词版本，也不重新调用模型。
  const loosened = await putSettings(server, { fitMin: 2, pickMinScore: 60 });
  assert.equal(loosened.status, 200);
  assert.equal(loosened.body.screeningPromptVersion, 3);
  assert.equal(loosened.body.scoringPromptVersion, 3);
  assert.deepEqual(
    (await worth(server)).map((entry) => entry.title),
    ["新条目", "旧条目"],
  );
  assert.deepEqual(await rejected(server), []);
  const tightened = await putSettings(server, { pickMinScore: 90 });
  assert.equal(tightened.status, 200);
  assert.deepEqual(await worth(server), []);
  await server.modelRunner!.tick();
  assert.equal(gateway.screeningRequests, 2);
  assert.equal(gateway.chatRequests, 2);
});

test("详情返回初筛三项、评分、理由、要点、当前阈值和 score", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  const pushed = await push(server, "bilibili", [
    item({ title: "详情", publishedAt: new Date(Date.now() - 2 * DAY_MS).toISOString(), tagIds: [tagId] }),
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
  assert.ok(body.score !== null && body.score > 0 && body.score <= 1);
  assert.equal(body.topicId, topicId);
  assert.equal(body.topicName, "主题");
});

test("精选包含达标的无反馈条目和 👍 条目（无分数），不包含 👎", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  const pushed = await push(server, "bilibili", [
    item({ title: "达标的没有反馈", publishedAt: new Date().toISOString(), tagIds: [tagId] }),
    item({ title: "只点了赞", publishedAt: new Date(Date.now() - 2 * DAY_MS).toISOString(), tagIds: [tagId] }),
    item({ title: "点过没用", publishedAt: new Date(Date.now() - 1 * DAY_MS).toISOString(), tagIds: [tagId] }),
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
  assert.equal(items[0]!.score !== null && items[0]!.score > 0, true);
  assert.equal(items[0]!.feedback, null);
  assert.equal(items[1]!.score, null);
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
  assert.equal(initial.body.pickMinScore, 75);
  assert.equal(initial.body.screeningPromptVersion, 1);

  const badCases: Record<string, unknown>[] = [
    { isAdMax: 1.5 },
    { fitMin: 1.5 },
    { actionableMin: 4 },
    { freshnessHalfLifeDays: 0 },
    { pickMinScore: 1.5 },
    { pickMinScore: -1 },
    { pickMinScore: 101 },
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
