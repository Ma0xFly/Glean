import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createRequestHandler, type ServerBuild } from "react-router";
import { createServer } from "vite";
import { startTestServer, type TestServer } from "./helpers.ts";

const TOKEN = "admin-config-page-token";

interface AdminConfig {
  topics: { id: number; name: string; tags: { id: number; name: string; enabled: boolean }[] }[];
  keywords: { id: number; tagId: number; searchTerm: string; enabled: boolean }[];
  wechatSubscriptions: { id: number; accountName: string }[];
}

interface IngestConfig {
  keywords: { keywordId: number; tagId: number; searchTerm: string }[];
  tagsWithoutLimits: { tagId: number; source: string }[];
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

async function ingestConfig(server: TestServer): Promise<IngestConfig> {
  const response = await fetch(`${server.baseUrl}/api/ingest/config`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(response.status, 200);
  return (await response.json()) as IngestConfig;
}

/** 页面的 action 只认表单；用和浏览器一样的 form-urlencoded 提交，不经过 JSON 管理接口。 */
async function postConfigForm(server: TestServer, fields: Record<string, string>): Promise<Response> {
  return fetch(`${server.baseUrl}/admin/config`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
    redirect: "manual",
  });
}

async function itemTagCount(dbPath: string): Promise<number> {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    // COUNT(*) 在 SQLite 里一定返回一行；断言成已知形状后再读，避免内联断言取值。
    const row = db.prepare("SELECT COUNT(*) AS count FROM item_tags").get() as { count: number } | undefined;
    return row?.count ?? 0;
  } finally {
    db.close();
  }
}

/** loader 会把数据嵌进 <script>；React 也会在相邻文本节点间插注释，去掉后才好断言句子。 */
function renderedMarkup(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<!-- -->/g, "");
}

test("后台配置页三层折叠可读，标签和关键词停用只影响采集配置", async (t) => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  t.after(() => vite.close());
  const build = (await vite.ssrLoadModule("virtual:react-router/server-build")) as ServerBuild;
  const web = createRequestHandler(build, "development");
  const server = await startTestServer({ ingestToken: TOKEN, web });
  t.after(() => server.close());

  // 页面 loader/action 通过 getDatabase() 读库；它只认环境变量，必须在第一次请求之前指到临时库。
  const previousDatabasePath = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = server.dbPath;
  t.after(() => {
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
  });

  const topic = await adminJson<{ id: number }>(server, "POST", "/topics", {
    name: "AI 使用",
    interestProfile: "关心可落地的用法",
  });
  const tag = await adminJson<{ id: number; enabled: boolean }>(server, "POST", "/tags", {
    topicId: topic.id,
    name: "FDE",
  });
  assert.equal(tag.enabled, true, "新标签默认启用");
  const bilibili = await adminJson<{ id: number; enabled: boolean }>(server, "POST", "/keywords", {
    tagId: tag.id,
    source: "bilibili",
    searchTerm: "FDE",
  });
  assert.equal(bilibili.enabled, true, "新关键词默认启用");
  const xKeyword = await adminJson<{ id: number }>(server, "POST", "/keywords", {
    tagId: tag.id,
    source: "x",
    searchTerm: "FDE 实践",
    xMinLikes: 50,
    xSinceDate: "2026-11-14",
  });
  await adminJson(server, "POST", "/wechat-subscriptions", { topicId: topic.id, accountName: "少数派" });

  // 历史条目：停用标签时要验证 item_tags 不被删。
  const pushed = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "bilibili",
      items: [
        {
          title: "历史条目",
          url: `https://example.com/${randomUUID()}`,
          tagIds: [tag.id],
          keywordId: bilibili.id,
        },
      ],
    }),
  });
  assert.equal(pushed.status, 200);
  assert.equal(await itemTagCount(server.dbPath), 1);

  const page = await fetch(`${server.baseUrl}/admin/config`);
  assert.equal(page.status, 200);
  const markup = renderedMarkup(await page.text());
  assert.ok(markup.includes("AI 使用"));
  assert.ok(markup.includes("标签 1 个 · 启用关键词 2 个"), "主题概要显示标签数和实际启用的关键词数");
  assert.ok(markup.includes("关键词 2 个"), "标签行默认只显示关键词数");
  assert.ok(markup.includes("收藏 · 30 天 · 20 条"), "B站关键词概要显示采集条件");
  assert.ok(markup.includes("赞≥50 · 2026-11-14 起"), "X 关键词概要显示点赞下限和起始日期");
  assert.ok(
    markup.includes("删除标签「FDE」会删除该标签的 2 个关键词，历史条目上的这个标签也会被移除。"),
    "删除标签写明会连带删除的关键词数量",
  );
  assert.ok(markup.includes("历史条目上的这个标签也会被移除"));
  assert.ok(
    markup.includes("1 个标签、2 个关键词和 1 个公众号"),
    "删除主题会写明连带删除的公众号数量",
  );
  assert.match(
    markup,
    /<details[^>]*\bopen\b[^>]*>\s*<summary[^>]*>\s*<h2[^>]*>AI 使用<\/h2>/,
    "第一个主题默认展开",
  );
  assert.equal(
    (markup.match(/<details[^>]*\bopen\b/g) ?? []).length,
    1,
    "其余主题、标签和关键词默认折叠",
  );
  const tagAdvancedStart = markup.indexOf('aria-label="高级：FDE 的清理与删除"');
  const tagDeleteButton = markup.indexOf(">删除标签</button>");
  assert.ok(tagAdvancedStart >= 0, "标签的高级折叠区有可读标签");
  assert.ok(tagAdvancedStart < tagDeleteButton, "删除标签收在高级折叠区");
  assert.ok(
    !markup.slice(tagAdvancedStart, tagDeleteButton).includes("</details>"),
    "删除标签按钮仍在高级折叠区内，没有落到外面和保存按钮并排",
  );
  assert.ok(markup.includes("监控的公众号"));
  assert.ok(markup.includes("采集设置"));
  assert.ok(markup.includes('name="maxAgeDays"'));
  assert.ok(markup.includes("时效门槛（发布超过 N 天淘汰）"));
  assert.ok(markup.includes("发布时间早于 N 天的条目判为超出范围，默认 20"));

  // 停用关键词：采集配置不再返回它，后台仍能看到并重新启用。
  const disabledKeyword = await postConfigForm(server, {
    intent: "keyword.toggle",
    id: String(xKeyword.id),
    enabled: "0",
  });
  assert.ok([302, 303].includes(disabledKeyword.status), `停用关键词应重定向，实际 ${disabledKeyword.status}`);
  assert.deepEqual(
    (await ingestConfig(server)).keywords.map((keyword) => keyword.searchTerm),
    ["FDE"],
  );
  const afterKeywordToggle = await adminJson<AdminConfig>(server, "GET", "/config");
  assert.equal(afterKeywordToggle.keywords.find((keyword) => keyword.id === xKeyword.id)?.enabled, false);
  const keywordOffMarkup = renderedMarkup(await (await fetch(`${server.baseUrl}/admin/config`)).text());
  assert.match(keywordOffMarkup, /title="启用关键词 FDE 实践"/, "停用的关键词仍在页面上，可以重新启用");

  await postConfigForm(server, { intent: "keyword.toggle", id: String(xKeyword.id), enabled: "1" });
  assert.deepEqual(
    (await ingestConfig(server)).keywords.map((keyword) => keyword.searchTerm).sort(),
    ["FDE", "FDE 实践"],
  );

  // 停用标签：它下面的关键词都不返回，但关键词自己的开关保持不变，历史 item_tags 不删。
  const disabledTag = await postConfigForm(server, { intent: "tag.toggle", id: String(tag.id), enabled: "0" });
  assert.ok([302, 303].includes(disabledTag.status), `停用标签应重定向，实际 ${disabledTag.status}`);
  const tagOffConfig = await ingestConfig(server);
  assert.deepEqual(tagOffConfig.keywords, []);
  assert.deepEqual(tagOffConfig.tagsWithoutLimits, [], "停用标签不再提示补上下限");
  assert.equal(await itemTagCount(server.dbPath), 1, "停用标签不能删除历史 item_tags");
  const afterTagToggle = await adminJson<AdminConfig>(server, "GET", "/config");
  assert.equal(afterTagToggle.topics[0]!.tags[0]!.enabled, false);
  assert.deepEqual(
    afterTagToggle.keywords.map((keyword) => keyword.enabled),
    [true, true],
    "标签停用不改关键词自己的开关",
  );
  const disabledMarkup = renderedMarkup(await (await fetch(`${server.baseUrl}/admin/config`)).text());
  assert.match(disabledMarkup, /title="启用标签 FDE"/, "后台仍显示停用的标签，可以重新启用");
  assert.ok(disabledMarkup.includes("启用关键词 0 个"), "主题概要按实际进入采集配置的数量算");

  // 重新启用标签：两个关键词一起恢复，历史标签仍在。
  await postConfigForm(server, { intent: "tag.toggle", id: String(tag.id), enabled: "1" });
  assert.deepEqual(
    (await ingestConfig(server)).keywords.map((keyword) => keyword.searchTerm).sort(),
    ["FDE", "FDE 实践"],
  );
  assert.equal(await itemTagCount(server.dbPath), 1);

  // 公众号和采集设置独立放在主题列表后面。
  assert.ok(disabledMarkup.indexOf("监控的公众号") > disabledMarkup.indexOf("添加主题"));
  assert.ok(disabledMarkup.indexOf("采集设置") > disabledMarkup.indexOf("监控的公众号"));

  // 配置页和模型判断页都能改精选门槛，保存后经同一模型设置接口读回新值。
  assert.ok(disabledMarkup.includes("模型设置"));
  assert.ok(disabledMarkup.includes('name="pickMinScore"'));
  const modelMarkup = renderedMarkup(await (await fetch(`${server.baseUrl}/admin/model`)).text());
  assert.ok(modelMarkup.includes('name="pickMinScore"'));
  const savedPick = await postConfigForm(server, { intent: "model.pickMinScore", pickMinScore: "80" });
  assert.ok([302, 303].includes(savedPick.status), `保存精选门槛应重定向，实际 ${savedPick.status}`);
  const savedSettings = await adminJson<Record<string, unknown>>(server, "GET", "/model-settings");
  assert.equal(savedSettings.pickMinScore, 80);

  const modelForm = await fetch(`${server.baseUrl}/admin/model`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      screeningPrompt: String(savedSettings.screeningPrompt),
      scoringPrompt: String(savedSettings.scoringPrompt),
      isAdMax: String(savedSettings.isAdMax),
      fitMin: String(savedSettings.fitMin),
      actionableMin: String(savedSettings.actionableMin),
      scoreWeight: String(savedSettings.scoreWeight),
      freshnessWeight: String(savedSettings.freshnessWeight),
      freshnessHalfLifeDays: String(savedSettings.freshnessHalfLifeDays),
      pickMinScore: "85",
    }),
    redirect: "manual",
  });
  assert.ok([302, 303].includes(modelForm.status), `模型判断页保存应重定向，实际 ${modelForm.status}`);
  const afterModelForm = await adminJson<{ pickMinScore: number }>(server, "GET", "/model-settings");
  assert.equal(afterModelForm.pickMinScore, 85);
});
