import assert from "node:assert/strict";
import test from "node:test";
import { startTestServer, type TestServer } from "./helpers.ts";

const TOKEN = "test-ingest-token";

interface AdminConfig {
  topics: {
    id: number;
    name: string;
    interestProfile: string;
    interestProfileVersion: number;
    tags: { id: number; topicId: number; name: string }[];
  }[];
  keywords: {
    id: number;
    tagId: number;
    source: "bilibili" | "x";
    searchTerm: string;
    bilibiliOrder: string | null;
    windowDays: number | null;
    fetchLimit: number | null;
    xMinLikes: number | null;
    xSinceDate: string | null;
  }[];
  engagementLimits: { id: number; tagId: number; source: string; minValue: number | null; maxValue: number | null }[];
  wechatSubscriptions: { id: number; topicId: number; accountName: string; accountId: string | null }[];
  settings: { xSearchIntervalSeconds: number; xKeywordLimit: number; maxAgeDays: number };
}

interface TopicProfile {
  id: number;
  name: string;
  interestProfile: string;
  interestProfileVersion: number;
}

interface IngestConfig {
  keywords: {
    keywordId: number;
    topicId: number;
    topic: string;
    tagId: number;
    tag: string;
    source: "bilibili" | "x";
    searchTerm: string;
    order?: string;
    windowDays?: number;
    fetchLimit?: number;
    minLikes?: number | null;
    sinceDate?: string | null;
  }[];
  engagementLimits: { tagId: number; source: string; minValue: number | null; maxValue: number | null }[];
  tagsWithoutLimits: { tagId: number; tag: string; topicId: number; topic: string; source: "bilibili" | "x" }[];
  wechatSubscriptions: { topicId: number; topic: string; accountName: string; accountId: string | null }[];
  xSearchIntervalSeconds: number;
  xKeywordLimit: number;
  maxAgeDays: number;
}

async function admin(server: TestServer, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${server.baseUrl}/api/admin${path}`, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function adminJson<T>(server: TestServer, method: string, path: string, body?: unknown): Promise<T> {
  const response = await admin(server, method, path, body);
  assert.ok(response.ok, `${method} ${path} 返回 ${response.status}: ${await response.clone().text()}`);
  return (await response.json()) as T;
}

async function ingestConfig(server: TestServer, authorization = `Bearer ${TOKEN}`): Promise<IngestConfig> {
  const response = await fetch(`${server.baseUrl}/api/ingest/config`, { headers: { Authorization: authorization } });
  assert.equal(response.status, 200);
  return (await response.json()) as IngestConfig;
}

async function createTopic(server: TestServer, name: string, interestProfile = ""): Promise<number> {
  const topic = await adminJson<{ id: number }>(server, "POST", "/topics", { name, interestProfile });
  return topic.id;
}

async function createTag(server: TestServer, topicId: number, name: string): Promise<number> {
  const tag = await adminJson<{ id: number }>(server, "POST", "/tags", { topicId, name });
  return tag.id;
}

test("主题、标签、关键词可以增删改，B站默认值生效", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "AI 使用", "关心可落地的用法");
  const tagId = await createTag(server, topicId, "FDE");

  const created = await adminJson<{ id: number; bilibiliOrder: string; windowDays: number; fetchLimit: number }>(
    server,
    "POST",
    "/keywords",
    { tagId, source: "bilibili", searchTerm: "FDE" },
  );
  assert.equal(created.bilibiliOrder, "favorite");
  assert.equal(created.windowDays, 30);
  assert.equal(created.fetchLimit, 20);

  const updated = await adminJson<{ bilibiliOrder: string; windowDays: number; fetchLimit: number }>(
    server,
    "PATCH",
    `/keywords/${created.id}`,
    { bilibiliOrder: "latest", windowDays: 7, fetchLimit: 5, searchTerm: "FDE 实践" },
  );
  assert.equal(updated.bilibiliOrder, "latest");
  assert.equal(updated.windowDays, 7);
  assert.equal(updated.fetchLimit, 5);

  const snapshot = await adminJson<AdminConfig>(server, "GET", "/config");
  assert.equal(snapshot.keywords.length, 1);
  assert.equal(snapshot.keywords[0]!.searchTerm, "FDE 实践");
  assert.equal(snapshot.keywords[0]!.bilibiliOrder, "latest");

  await adminJson(server, "PATCH", `/topics/${topicId}`, { interestProfile: "改成另一段画像" });
  const renamed = await adminJson<AdminConfig>(server, "GET", "/config");
  assert.equal(renamed.topics[0]!.interestProfile, "改成另一段画像");
  assert.equal(renamed.topics[0]!.interestProfileVersion, 1, "兴趣画像变化要升版本");

  await adminJson(server, "DELETE", `/keywords/${created.id}`);
  await adminJson(server, "DELETE", `/tags/${tagId}`);
  await adminJson(server, "DELETE", `/topics/${topicId}`);
  const empty = await adminJson<AdminConfig>(server, "GET", "/config");
  assert.deepEqual(empty.topics, []);
  assert.deepEqual(empty.keywords, []);
});

test("主题画像 JSON 接口可读回，版本只随内容变化", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const first = await createTopic(server, "AI 使用", "关心可落地的用法");
  const second = await createTopic(server, "Omarchy");

  const listed = await adminJson<TopicProfile[]>(server, "GET", "/topics");
  assert.deepEqual(listed, [
    { id: first, name: "AI 使用", interestProfile: "关心可落地的用法", interestProfileVersion: 0 },
    { id: second, name: "Omarchy", interestProfile: "", interestProfileVersion: 0 },
  ]);

  const written = await adminJson<TopicProfile>(server, "PUT", `/topics/${first}/profile`, {
    interestProfile: "  更关心能直接照做的步骤  ",
  });
  assert.equal(written.interestProfile, "更关心能直接照做的步骤", "首尾空白不入库");
  assert.equal(written.interestProfileVersion, 1);
  assert.equal(written.name, "AI 使用");

  const unchanged = await adminJson<TopicProfile>(server, "PUT", `/topics/${first}/profile`, {
    interestProfile: "更关心能直接照做的步骤",
  });
  assert.equal(unchanged.interestProfileVersion, 1, "内容相同不升版本");

  const changed = await adminJson<TopicProfile>(server, "PUT", `/topics/${first}/profile`, {
    interestProfile: "更关心能直接照做的步骤，以及踩坑记录",
  });
  assert.equal(changed.interestProfileVersion, 2);
  assert.equal(changed.interestProfile, "更关心能直接照做的步骤，以及踩坑记录");

  const reread = await adminJson<TopicProfile[]>(server, "GET", "/topics");
  assert.equal(reread[0]!.interestProfileVersion, 2);
  assert.equal(reread[0]!.interestProfile, "更关心能直接照做的步骤，以及踩坑记录");

  // 边界：去空白后 1 字通过、2000 字通过、2001 字和纯空白 400。
  const oneChar = await adminJson<TopicProfile>(server, "PUT", `/topics/${second}/profile`, { interestProfile: " 关 " });
  assert.equal(oneChar.interestProfile, "关");
  assert.equal(oneChar.interestProfileVersion, 1);

  const maxLength = await adminJson<TopicProfile>(server, "PUT", `/topics/${second}/profile`, {
    interestProfile: "字".repeat(2000),
  });
  assert.equal(maxLength.interestProfile.length, 2000);
  assert.equal(maxLength.interestProfileVersion, 2);

  const tooLong = await admin(server, "PUT", `/topics/${second}/profile`, { interestProfile: "字".repeat(2001) });
  assert.equal(tooLong.status, 400);
  assert.deepEqual(Object.keys((await tooLong.json()) as object).sort(), ["error", "message"]);

  const blank = await admin(server, "PUT", `/topics/${second}/profile`, { interestProfile: "   " });
  assert.equal(blank.status, 400);

  const notString = await admin(server, "PUT", `/topics/${second}/profile`, { interestProfile: 42 });
  assert.equal(notString.status, 400);

  const missingTopic = await admin(server, "PUT", "/topics/9999/profile", { interestProfile: "画像" });
  assert.equal(missingTopic.status, 404);

  // 后台表单路径仍走同一段版本规则。
  const formUpdate = await adminJson<{ interestProfile: string; interestProfileVersion: number }>(
    server,
    "PATCH",
    `/topics/${second}`,
    { interestProfile: "表单保存的画像" },
  );
  assert.equal(formUpdate.interestProfile, "表单保存的画像");
  assert.equal(formUpdate.interestProfileVersion, 3);
});

test("X 关键词的点赞下限和日期可以留空，也可以填值", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "Omarchy");
  const tagId = await createTag(server, topicId, "插件生态");

  await adminJson(server, "POST", "/keywords", { tagId, source: "x", searchTerm: "omarchy plugin" });
  const withDate = await adminJson<{ id: number }>(server, "POST", "/keywords", {
    tagId,
    source: "x",
    searchTerm: "omarchy",
    xMinLikes: 25,
    xSinceDate: "2026-06-01",
  });

  const config = await ingestConfig(server);
  const plain = config.keywords.find((keyword) => keyword.searchTerm === "omarchy plugin");
  assert.ok(plain);
  assert.equal(plain.minLikes, null);
  assert.equal(plain.sinceDate, null);
  assert.equal(plain.order, undefined, "X 关键词不带 B站 的采集条件");

  const dated = config.keywords.find((keyword) => keyword.searchTerm === "omarchy");
  assert.ok(dated);
  assert.equal(dated.minLikes, 25);
  assert.equal(dated.sinceDate, "2026-06-01");

  const cleared = await adminJson<{ xMinLikes: number | null; xSinceDate: string | null }>(
    server,
    "PATCH",
    `/keywords/${withDate.id}`,
    { xMinLikes: null, xSinceDate: null },
  );
  assert.equal(cleared.xMinLikes, null);
  assert.equal(cleared.xSinceDate, null);
});

test("互动量上下限按标签和信源保存，下限可以为空", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "Omarchy");
  const tagId = await createTag(server, topicId, "插件生态");

  const saved = await adminJson<{ id: number; minValue: number | null; maxValue: number | null }>(
    server,
    "PUT",
    "/engagement-limits",
    { tagId, source: "bilibili", minValue: null, maxValue: 5000 },
  );
  assert.equal(saved.minValue, null);
  assert.equal(saved.maxValue, 5000);

  // 只有 B站 有上下限行，X 仍然算「没设」。
  assert.deepEqual((await ingestConfig(server)).tagsWithoutLimits, [
    { tagId, tag: "插件生态", topicId, topic: "Omarchy", source: "x" },
  ]);

  const overwritten = await adminJson<{ id: number; minValue: number | null; maxValue: number | null }>(
    server,
    "PUT",
    "/engagement-limits",
    { tagId, source: "bilibili", minValue: 100, maxValue: 9000 },
  );
  assert.equal(overwritten.id, saved.id, "同一标签同一信源只有一组上下限");
  assert.equal(overwritten.minValue, 100);

  await adminJson(server, "PUT", "/engagement-limits", { tagId, source: "x", minValue: null, maxValue: null });
  const snapshot = await adminJson<AdminConfig>(server, "GET", "/config");
  assert.deepEqual(
    snapshot.engagementLimits.map((limit) => [limit.source, limit.minValue, limit.maxValue]),
    [
      ["bilibili", 100, 9000],
      ["x", null, null],
    ],
  );

  // 行存在但上下限都为空，是主动保存过的配置，不算「没设上下限」。
  assert.deepEqual((await ingestConfig(server)).tagsWithoutLimits, []);

  const invalid = await admin(server, "PUT", "/engagement-limits", { tagId, source: "x", minValue: 10, maxValue: 5 });
  assert.equal(invalid.status, 400);

  const config = await ingestConfig(server);
  assert.deepEqual(
    config.engagementLimits.find((limit) => limit.source === "bilibili"),
    { tagId, source: "bilibili", minValue: 100, maxValue: 9000 },
  );

  await adminJson(server, "DELETE", `/engagement-limits/${overwritten.id}`);
  const afterDelete = await adminJson<AdminConfig>(server, "GET", "/config");
  assert.equal(afterDelete.engagementLimits.length, 1);
  assert.deepEqual((await ingestConfig(server)).tagsWithoutLimits, [
    { tagId, tag: "插件生态", topicId, topic: "Omarchy", source: "bilibili" },
  ]);
});

test("公众号按主题录入、改名、删除，删主题时一起消失", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "AI 使用");
  const subscription = await adminJson<{ id: number; accountName: string }>(server, "POST", "/wechat-subscriptions", {
    topicId,
    accountName: "少数派",
  });
  assert.equal(subscription.accountName, "少数派");

  const renamed = await adminJson<{ accountName: string; accountId: string | null }>(
    server,
    "PATCH",
    `/wechat-subscriptions/${subscription.id}`,
    { accountName: "少数派 sspai", accountId: "sspai" },
  );
  assert.equal(renamed.accountName, "少数派 sspai");
  assert.equal(renamed.accountId, "sspai");

  const config = await ingestConfig(server);
  assert.deepEqual(config.wechatSubscriptions, [
    { topicId, topic: "AI 使用", accountName: "少数派 sspai", accountId: "sspai" },
  ]);

  await adminJson(server, "DELETE", `/topics/${topicId}`);
  const afterDelete = await adminJson<AdminConfig>(server, "GET", "/config");
  assert.deepEqual(afterDelete.wechatSubscriptions, []);
  const configAfterDelete = await ingestConfig(server);
  assert.deepEqual(configAfterDelete.wechatSubscriptions, []);
});

test("非法输入返回 4xx 和明确提示，不返回 500", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "AI 使用");

  const duplicateTopic = await admin(server, "POST", "/topics", { name: "AI 使用" });
  assert.equal(duplicateTopic.status, 409);
  assert.match(((await duplicateTopic.json()) as { error: string }).error, /已存在/);

  const blankTopic = await admin(server, "POST", "/topics", { name: "   " });
  assert.equal(blankTopic.status, 400);

  const missingDelete = await admin(server, "DELETE", "/topics/9999");
  assert.equal(missingDelete.status, 404);

  const tagId = await createTag(server, topicId, "FDE");
  const duplicateTag = await admin(server, "POST", "/tags", { topicId, name: "FDE" });
  assert.equal(duplicateTag.status, 409);

  const missingTag = await admin(server, "POST", "/tags", { topicId: 9999, name: "不存在" });
  assert.equal(missingTag.status, 404);

  const badSource = await admin(server, "POST", "/keywords", { tagId, source: "youtube", searchTerm: "x" });
  assert.equal(badSource.status, 400);

  const badOrder = await admin(server, "POST", "/keywords", {
    tagId,
    source: "bilibili",
    searchTerm: "x",
    bilibiliOrder: "hot",
  });
  assert.equal(badOrder.status, 400);

  const wrongConditions = await admin(server, "POST", "/keywords", {
    tagId,
    source: "bilibili",
    searchTerm: "x",
    xMinLikes: 10,
  });
  assert.equal(wrongConditions.status, 400);

  const badDate = await admin(server, "POST", "/keywords", {
    tagId,
    source: "x",
    searchTerm: "x",
    xSinceDate: "2026-02-30",
  });
  assert.equal(badDate.status, 400);

  const duplicateKeyword = await admin(server, "POST", "/keywords", { tagId, source: "bilibili", searchTerm: "x" });
  assert.equal(duplicateKeyword.status, 201);
  const again = await admin(server, "POST", "/keywords", { tagId, source: "bilibili", searchTerm: "x" });
  assert.equal(again.status, 409);

  const missingKeywordUpdate = await admin(server, "PATCH", "/keywords/9999", { searchTerm: "y" });
  assert.equal(missingKeywordUpdate.status, 404);
});

test("设置项默认 30 秒 / 6 个，可以修改并立即反映", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const initial = await ingestConfig(server);
  assert.equal(initial.xSearchIntervalSeconds, 30);
  assert.equal(initial.xKeywordLimit, 6);
  assert.equal(initial.maxAgeDays, 20);

  const updated = await adminJson<{ xSearchIntervalSeconds: number; xKeywordLimit: number; maxAgeDays: number }>(
    server,
    "PUT",
    "/settings",
    { xSearchIntervalSeconds: 45, xKeywordLimit: 8 },
  );
  assert.deepEqual(updated, { xSearchIntervalSeconds: 45, xKeywordLimit: 8, maxAgeDays: 20 });

  const afterUpdate = await ingestConfig(server);
  assert.equal(afterUpdate.xSearchIntervalSeconds, 45);
  assert.equal(afterUpdate.xKeywordLimit, 8);
  assert.equal(afterUpdate.maxAgeDays, 20);

  const invalid = await admin(server, "PUT", "/settings", { xKeywordLimit: 0 });
  assert.equal(invalid.status, 400);

  // 后台改动后不重启、不缓存：下一次请求就拿新值。
  await adminJson(server, "PUT", "/settings", { xSearchIntervalSeconds: 12 });
  assert.equal((await ingestConfig(server)).xSearchIntervalSeconds, 12);
});

test("时效门槛 maxAgeDays 默认 20，可保存、校验范围并反映到采集配置", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  assert.equal((await ingestConfig(server)).maxAgeDays, 20);
  assert.equal((await adminJson<AdminConfig>(server, "GET", "/config")).settings.maxAgeDays, 20);

  const updated = await adminJson<{ xSearchIntervalSeconds: number; xKeywordLimit: number; maxAgeDays: number }>(
    server,
    "PUT",
    "/settings",
    { maxAgeDays: 14 },
  );
  assert.deepEqual(updated, { xSearchIntervalSeconds: 30, xKeywordLimit: 6, maxAgeDays: 14 });
  assert.equal((await ingestConfig(server)).maxAgeDays, 14);
  assert.equal((await adminJson<AdminConfig>(server, "GET", "/config")).settings.maxAgeDays, 14);

  // 0、负数、非整数、>3650 都拒绝，且不能改掉已保存的值。
  for (const maxAgeDays of [0, -1, 1.5, 3651]) {
    const response = await admin(server, "PUT", "/settings", { maxAgeDays });
    assert.equal(response.status, 400, `maxAgeDays=${maxAgeDays} 应被拒绝`);
  }
  assert.equal((await ingestConfig(server)).maxAgeDays, 14);

  // 1 和 3650 是合法边界；只改其它设置不会把时效门槛重置。
  await adminJson(server, "PUT", "/settings", { maxAgeDays: 1 });
  await adminJson(server, "PUT", "/settings", { maxAgeDays: 3650 });
  await adminJson(server, "PUT", "/settings", { xSearchIntervalSeconds: 12 });
  assert.equal((await ingestConfig(server)).maxAgeDays, 3650);
});

test("GET /api/ingest/config 需要令牌，返回采集脚本所需结构", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const missing = await fetch(`${server.baseUrl}/api/ingest/config`);
  assert.equal(missing.status, 401);

  const wrong = await fetch(`${server.baseUrl}/api/ingest/config`, { headers: { Authorization: "Bearer nope" } });
  assert.equal(wrong.status, 401);

  const topicId = await createTopic(server, "Omarchy", "关心插件与主题");
  const tagId = await createTag(server, topicId, "插件生态");
  const secondTagId = await createTag(server, topicId, "还没设上下限");
  const bilibiliKeyword = await adminJson<{ id: number }>(server, "POST", "/keywords", {
    tagId,
    source: "bilibili",
    searchTerm: "omarchy 插件",
  });
  const xKeyword = await adminJson<{ id: number }>(server, "POST", "/keywords", {
    tagId,
    source: "x",
    searchTerm: "omarchy",
    xMinLikes: 10,
    xSinceDate: "2026-01-01",
  });
  await adminJson(server, "POST", "/wechat-subscriptions", { topicId, accountName: "少数派" });
  await adminJson(server, "PUT", "/engagement-limits", { tagId, source: "bilibili", minValue: null, maxValue: 800 });

  const config = await ingestConfig(server);
  assert.deepEqual(config.keywords, [
    {
      keywordId: bilibiliKeyword.id,
      topicId,
      topic: "Omarchy",
      tagId,
      tag: "插件生态",
      source: "bilibili",
      searchTerm: "omarchy 插件",
      order: "favorite",
      windowDays: 30,
      fetchLimit: 20,
    },
    {
      keywordId: xKeyword.id,
      topicId,
      topic: "Omarchy",
      tagId,
      tag: "插件生态",
      source: "x",
      searchTerm: "omarchy",
      minLikes: 10,
      sinceDate: "2026-01-01",
    },
  ]);
  // 第一个标签只有 B站 的上下限行；第二个标签两个信源都没设，按 tagId 再按 source 排序。
  assert.deepEqual(config.tagsWithoutLimits, [
    { tagId, tag: "插件生态", topicId, topic: "Omarchy", source: "x" },
    { tagId: secondTagId, tag: "还没设上下限", topicId, topic: "Omarchy", source: "bilibili" },
    { tagId: secondTagId, tag: "还没设上下限", topicId, topic: "Omarchy", source: "x" },
  ]);
  assert.equal(config.xSearchIntervalSeconds, 30);
  assert.equal(config.xKeywordLimit, 6);
  assert.equal(config.maxAgeDays, 20);
});
