import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { createRequestHandler, type ServerBuild } from "react-router";
import { createServer } from "vite";
import { seedJudgment, seedScreening, setFirstSeenAt, startTestServer, type TestServer } from "./helpers.ts";
import type { FilterSheetRenderProps } from "./sheet-render.tsx";

const TOKEN = "pages-test-token";
const DAY_MS = 86_400_000;

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString();
}

interface IngestResponse {
  results: { id: number | null }[];
}

/** 页面 SSR 会把 loader 数据嵌进 <script>；这里只看真正渲染出来的标记。 */
function renderedMarkup(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/g, "");
}

/** 启动带 SSR 页面路由的测试服务，并把页面 loader 的数据库指到临时库。 */
async function startPagesServer(t: TestContext): Promise<TestServer> {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  t.after(() => vite.close());
  const build = (await vite.ssrLoadModule("virtual:react-router/server-build")) as ServerBuild;
  const web = createRequestHandler(build, "development");
  const server = await startTestServer({ ingestToken: TOKEN, web });
  t.after(() => server.close());

  // 页面 loader 通过 getDatabase() 读库；它只认环境变量，必须在第一次请求之前指到临时库。
  const previousDatabasePath = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = server.dbPath;
  t.after(() => {
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
  });
  return server;
}

test("卡片标题是原文外链、整卡可点进详情并显示推荐理由；详情页不再显示全文和字幕", async (t) => {
  const server = await startPagesServer(t);

  const url = `https://example.com/${randomUUID()}`;
  const pushed = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "bilibili",
      items: [
        { title: "页面标题", url, summary: "英文来源简介", content: "正文不应展示", transcript: "字幕不应展示" },
        { title: "待生成标题", url: `https://example.com/${randomUUID()}`, summary: "另一条英文简介" },
      ],
    }),
  });
  assert.equal(pushed.status, 200);
  const ingested = (await pushed.json()) as IngestResponse;
  const id = ingested.results[0]!.id!;
  assert.ok(id);

  const db = new DatabaseSync(server.dbPath);
  try {
    db.prepare(
      `INSERT INTO item_recommendations (item_id, content_hash, recommendation, model, prompt_version)
       SELECT id, content_hash, ?, 'test-model', 1 FROM items WHERE id = ?`,
    ).run("中文推荐理由", id);
  } finally {
    db.close();
  }

  const home = await fetch(`${server.baseUrl}/`);
  assert.equal(home.status, 200);
  const homeMarkup = renderedMarkup(await home.text());
  assert.ok(
    homeMarkup.includes(`href="${url}" target="_blank" rel="noopener noreferrer"`),
    "卡片标题应直接打开原文并新开标签页",
  );
  // 整卡可点靠的是详情链接上铺满卡片的伪元素；只断言 href 存在会漏掉它被删掉的情况。
  const detailLink = (homeMarkup.match(/<a [^>]*href="\/items\/\d+"[^>]*>/g) ?? []).find((tag) =>
    tag.includes("after:inset-0"),
  );
  assert.ok(detailLink, "详情链接应铺满整张卡片");
  assert.ok(/<h3 class="relative z-10/.test(homeMarkup), "标题要浮在详情链接层之上，否则点不到原文");
  assert.ok(!homeMarkup.includes(">详情<"), "不再有单独的「详情」按钮");
  assert.ok(homeMarkup.includes("中文推荐理由"));
  assert.ok(homeMarkup.includes("正在生成推荐理由…"), "没有推荐理由的卡片显示占位");
  assert.ok(!homeMarkup.includes("英文来源简介"), "卡片不回退显示来源简介");
  assert.ok(!homeMarkup.includes("另一条英文简介"), "占位卡也不回退显示来源简介");

  const detail = await fetch(`${server.baseUrl}/items/${id}`);
  assert.equal(detail.status, 200);
  const detailMarkup = renderedMarkup(await detail.text());
  assert.ok(detailMarkup.includes("页面标题"));
  assert.ok(detailMarkup.includes("打开原文"));
  assert.ok(detailMarkup.includes("中文推荐理由"));
  assert.ok(detailMarkup.includes("原文简介"));
  assert.ok(detailMarkup.includes("英文来源简介"), "详情页保留原文简介，英文就显示英文");
  assert.ok(!detailMarkup.includes("正文不应展示"));
  assert.ok(!detailMarkup.includes("字幕不应展示"));
  assert.ok(!detailMarkup.includes("全文"), "详情页不再出现「全文」一段");
  assert.ok(!detailMarkup.includes("字幕"), "详情页不再出现「字幕」一段");

  const feed = await fetch(`${server.baseUrl}/api/feed`);
  assert.equal(feed.status, 200);
  const feedBody = (await feed.json()) as { items: { id: number; recommendation: string | null }[] };
  assert.equal(feedBody.items.find((entry) => entry.id === id)?.recommendation, "中文推荐理由");

  const api = await fetch(`${server.baseUrl}/api/items/${id}`);
  assert.equal(api.status, 200);
  const apiBody = (await api.json()) as { item: { recommendation: string | null } };
  assert.equal(apiBody.item.recommendation, "中文推荐理由");
});

test("卡片显示百分制整数分数，未打分的条目不显示分数；详情页用百分制排序分", async (t) => {
  const server = await startPagesServer(t);

  // 权重固定成 1 / 0，并把精选门槛设成 50，让 50 分条目进入精选；断言不依赖当前日期。
  const settings = await fetch(`${server.baseUrl}/api/admin/model-settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scoreWeight: 1, freshnessWeight: 0, pickMinScore: 50 }),
  });
  assert.equal(settings.status, 200);

  const topicResponse = await fetch(`${server.baseUrl}/api/admin/topics`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "页面主题" }),
  });
  assert.equal(topicResponse.status, 201);
  const topic = (await topicResponse.json()) as { id: number };

  const pushed = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "bilibili",
      items: [
        { title: "有分数条目", url: `https://example.com/${randomUUID()}`, publishedAt: daysAgoIso(3) },
        { title: "无分数条目", url: `https://example.com/${randomUUID()}`, publishedAt: daysAgoIso(2) },
        { title: "零分落选条目", url: `https://example.com/${randomUUID()}`, publishedAt: daysAgoIso(1) },
      ],
    }),
  });
  assert.equal(pushed.status, 200);
  const ingested = (await pushed.json()) as IngestResponse;
  const scoredId = ingested.results[0]!.id!;
  const unscoredId = ingested.results[1]!.id!;
  const zeroId = ingested.results[2]!.id!;
  assert.ok(scoredId && unscoredId && zeroId);

  // 有判断：贴合兴趣 2 + 可照做 1 = 3，占满分 6 的一半；打分权重 100% → 0.5 → 50 分。
  // 零分条目同样有判断，只是两项都是 0，未达标后进入落选列表。
  seedScreening(server, scoredId, { topicId: topic.id });
  seedJudgment(server, scoredId, topic.id, { fit: 2, actionable: 1 });
  seedScreening(server, zeroId, { topicId: topic.id });
  seedJudgment(server, zeroId, topic.id, { fit: 0, actionable: 0 });

  const home = await fetch(`${server.baseUrl}/`);
  assert.equal(home.status, 200);
  const homeMarkup = renderedMarkup(await home.text());
  const cards = homeMarkup.split("<article").slice(1);
  const scoredCard = cards.find((card) => card.includes("有分数条目"));
  const unscoredCard = cards.find((card) => card.includes("无分数条目"));
  assert.ok(scoredCard, "有分数的条目应渲染成卡片");
  assert.ok(unscoredCard, "无分数的条目应渲染成卡片");
  const scoredCardText = scoredCard.replace(/<[^>]*>/g, "");
  const unscoredCardText = unscoredCard.replace(/<[^>]*>/g, "");
  assert.ok(scoredCardText.includes("50 分"), "卡片显示百分制整数分数");
  assert.ok(!/\d+ 分/.test(unscoredCardText), "没有打分的条目卡片不显示分数");

  const worth = await fetch(`${server.baseUrl}/worth`);
  assert.equal(worth.status, 200);
  const worthText = renderedMarkup(await worth.text()).replace(/<[^>]*>/g, "");
  assert.ok(worthText.includes("50 分"));
  assert.ok(!/分\s*0\.\d+/.test(worthText), "精选不再保留两位小数的旧分数徽章");

  const rejected = await fetch(`${server.baseUrl}/rejected`);
  assert.equal(rejected.status, 200);
  const rejectedMarkup = renderedMarkup(await rejected.text());
  const rejectedCard = rejectedMarkup.split("<article").slice(1).find((card) => card.includes("零分落选条目"));
  assert.ok(rejectedCard, "零分落选条目应渲染成卡片");
  const rejectedCardText = rejectedCard.replace(/<[^>]*>/g, "");
  assert.ok(rejectedCardText.includes("0 分"), "有判断的 0 分仍显示，和没有打分的卡片区分开");

  const detail = await fetch(`${server.baseUrl}/items/${scoredId}`);
  assert.equal(detail.status, 200);
  const detailText = renderedMarkup(await detail.text()).replace(/<[^>]*>/g, "");
  assert.ok(detailText.includes("排序分 50 / 100"), "详情页按同一口径显示百分制排序分");
  assert.ok(!/排序分[^。]*\d+\.\d{4}/.test(detailText), "详情页不再出现四位小数排序分");

  const unscoredDetail = await fetch(`${server.baseUrl}/items/${unscoredId}`);
  assert.equal(unscoredDetail.status, 200);
  const unscoredDetailText = renderedMarkup(await unscoredDetail.text()).replace(/<[^>]*>/g, "");
  assert.ok(unscoredDetailText.includes("还没有打分"));
  assert.ok(!unscoredDetailText.includes("排序分"), "未打分的详情页不显示 0 分");

  // 发布时间在未来会让新鲜度项大于 1；卡片分数仍夹在 0–100。
  const cappedSettings = await fetch(`${server.baseUrl}/api/admin/model-settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scoreWeight: 0, freshnessWeight: 1 }),
  });
  assert.equal(cappedSettings.status, 200);
  const future = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const futurePushed = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "bilibili",
      items: [{ title: "封顶条目", url: `https://example.com/${randomUUID()}`, publishedAt: future }],
    }),
  });
  assert.equal(futurePushed.status, 200);
  const futureIngested = (await futurePushed.json()) as IngestResponse;
  const futureId = futureIngested.results[0]!.id!;
  assert.ok(futureId);
  seedScreening(server, futureId, { topicId: topic.id });
  seedJudgment(server, futureId, topic.id, { fit: 3, actionable: 3 });
  const homeAfter = await fetch(`${server.baseUrl}/`);
  assert.equal(homeAfter.status, 200);
  const cappedCard = renderedMarkup(await homeAfter.text())
    .split("<article")
    .slice(1)
    .find((card) => card.includes("封顶条目"));
  assert.ok(cappedCard, "封顶条目应渲染成卡片");
  const cappedCardText = cappedCard.replace(/<[^>]*>/g, "");
  assert.deepEqual(cappedCardText.match(/\d+ 分/g), ["100 分"], "超过 100 的原始分夹在 100");
});

test("列表按北京采集日期分组，组内情报按采集时间、精选按分数排序，时间栏显示采集时刻", async (t) => {
  const server = await startPagesServer(t);

  // 权重固定成 1 / 0，门槛 50，让 50 分和 100 分条目都进精选，专门验证组内按分数排序。
  const settings = await fetch(`${server.baseUrl}/api/admin/model-settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scoreWeight: 1, freshnessWeight: 0, pickMinScore: 50 }),
  });
  assert.equal(settings.status, 200);

  const topicResponse = await fetch(`${server.baseUrl}/api/admin/topics`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "分组主题" }),
  });
  assert.equal(topicResponse.status, 201);
  const topic = (await topicResponse.json()) as { id: number };

  const pushed = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "bilibili",
      items: [
        { title: "十四日采低分", url: `https://example.com/${randomUUID()}`, publishedAt: "2026-12-11T00:00:00Z" },
        { title: "十四日采高分", url: `https://example.com/${randomUUID()}`, publishedAt: "2026-12-20T00:00:00Z" },
        { title: "十三日采高分", url: `https://example.com/${randomUUID()}`, publishedAt: "2026-12-21T00:00:00Z" },
      ],
    }),
  });
  assert.equal(pushed.status, 200);
  const ingested = (await pushed.json()) as IngestResponse;
  const [lowId, highId, previousDayId] = ingested.results.map((entry) => entry.id!);
  assert.ok(lowId && highId && previousDayId);

  // 高分条目早采、低分条目晚采，且低分发布时间更旧：情报按采集时间排出低分在前，
  // 精选仍按排序分排出高分在前，两组顺序相反。
  seedScreening(server, lowId, { topicId: topic.id });
  seedJudgment(server, lowId, topic.id, { fit: 2, actionable: 1 });
  seedScreening(server, highId, { topicId: topic.id });
  seedJudgment(server, highId, topic.id, { fit: 3, actionable: 3 });
  seedScreening(server, previousDayId, { topicId: topic.id });
  seedJudgment(server, previousDayId, topic.id, { fit: 3, actionable: 3 });

  setFirstSeenAt(server, [
    { id: lowId, firstSeenAt: "2026-12-14T05:45:00.000Z" }, // 北京 12-14 13:45（晚批）
    { id: highId, firstSeenAt: "2026-12-13T16:30:00.000Z" }, // 北京 12-14 00:30（早批）
    { id: previousDayId, firstSeenAt: "2026-12-13T15:30:00.000Z" }, // 北京 12-13 23:30
  ]);

  const home = await fetch(`${server.baseUrl}/`);
  assert.equal(home.status, 200);
  const homeMarkup = renderedMarkup(await home.text());
  const homeDay14 = homeMarkup.match(/<section aria-label="12月14日"[\s\S]*?<\/section>/)?.[0];
  const homeDay13 = homeMarkup.match(/<section aria-label="12月13日"[\s\S]*?<\/section>/)?.[0];
  assert.ok(homeDay14, "情报按采集日期切出 12 月 14 日分组");
  assert.ok(homeDay13, "情报按采集日期切出 12 月 13 日分组");
  const homeDay14Text = homeDay14.replace(/<[^>]*>/g, "");
  assert.ok(homeDay14Text.includes("周一") && homeDay14Text.includes("12月14日"));
  assert.ok(homeDay14Text.includes("2 条"), "日期标头显示该组条数");
  assert.ok(homeDay14.includes("十四日采低分") && homeDay14.includes("十四日采高分"));
  assert.ok(!homeDay14.includes("十三日采高分"), "不同采集日不混在同一组");
  assert.ok(
    homeDay14.indexOf("十四日采低分") < homeDay14.indexOf("十四日采高分"),
    "同一采集日内按采集时间从新到旧，不看发布时间",
  );
  assert.ok(
    homeMarkup.replace(/<[^>]*>/g, "").includes("按采集日期分组，组内按采集时间从新到旧"),
    "情报页文案说明组内按采集时间排序",
  );
  assert.ok(
    homeMarkup.indexOf('aria-label="12月14日"') < homeMarkup.indexOf('aria-label="12月13日"'),
    "采集日期从新到旧",
  );

  const clockFor = (markup: string, firstSeenAt: string): string | undefined =>
    markup.match(new RegExp(`<time dateTime="${firstSeenAt}" class="mono hidden[^"]*">([^<]+)</time>`))?.[1];
  assert.equal(clockFor(homeMarkup, "2026-12-13T16:30:00.000Z"), "00:30", "左侧时间栏显示采集时刻");
  assert.equal(clockFor(homeMarkup, "2026-12-14T05:45:00.000Z"), "13:45");

  const lowCard = homeMarkup.split("<article").slice(1).find((card) => card.includes("十四日采低分"));
  assert.ok(lowCard);
  assert.ok(
    lowCard.replace(/<[^>]*>/g, "").includes("12-11 08:00"),
    "卡片 header 显示短发布时间且不带「发布」二字",
  );
  assert.ok(lowCard.includes('title="2026-12-11 08:00"'), "卡片时间 title 保留完整北京时间");
  assert.ok(!lowCard.includes("发布 2026"), "卡片时间文案不再带「发布」");

  const worth = await fetch(`${server.baseUrl}/worth`);
  assert.equal(worth.status, 200);
  const worthMarkup = renderedMarkup(await worth.text());
  const worthDay14 = worthMarkup.match(/<section aria-label="12月14日"[\s\S]*?<\/section>/)?.[0];
  assert.ok(worthDay14, "精选页也有采集日期标头");
  assert.ok(worthDay14.includes("十四日采低分") && worthDay14.includes("十四日采高分"));
  assert.ok(
    worthDay14.indexOf("十四日采高分") < worthDay14.indexOf("十四日采低分"),
    "精选仍按排序分从高到低，不受采集时间影响",
  );
  assert.ok(
    worthMarkup.indexOf('aria-label="12月14日"') < worthMarkup.indexOf('aria-label="12月13日"'),
    "精选也按采集日期从新到旧",
  );
  assert.ok(worthMarkup.replace(/<[^>]*>/g, "").includes("按采集日期分组，组内按排序分从高到低"));
  assert.ok(worthMarkup.includes("分组主题"), "精选保留主题徽章");
  assert.ok(worthMarkup.includes("留在精选") && worthMarkup.includes("离开精选，归入落选列表"));
  assert.equal(clockFor(worthMarkup, "2026-12-14T05:45:00.000Z"), "13:45");
});

test("页面使用情报/精选/落选文案；精选门槛 75 进 74 不进、👍 留精选、👎 留落选，改门槛立即生效", async (t) => {
  const server = await startPagesServer(t);

  const configured = await fetch(`${server.baseUrl}/api/admin/model-settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scoreWeight: 0.5, freshnessWeight: 0.5, pickMinScore: 75 }),
  });
  assert.equal(configured.status, 200);

  const topicResponse = await fetch(`${server.baseUrl}/api/admin/topics`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "精选主题" }),
  });
  assert.equal(topicResponse.status, 201);
  const topic = (await topicResponse.json()) as { id: number };

  const now = Date.now();
  const publishedAtFor = (score: number): string =>
    new Date(now - (-14 * Math.log((score - 0.5) / 0.5)) * 86_400_000).toISOString();
  const pushed = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "bilibili",
      items: [
        { title: "七十五分条目", url: `https://example.com/${randomUUID()}`, publishedAt: publishedAtFor(0.75) },
        { title: "七十四分条目", url: `https://example.com/${randomUUID()}`, publishedAt: publishedAtFor(0.74) },
        { title: "低分点赞条目", url: `https://example.com/${randomUUID()}` },
        { title: "点踩条目", url: `https://example.com/${randomUUID()}` },
      ],
    }),
  });
  assert.equal(pushed.status, 200);
  const ingested = (await pushed.json()) as IngestResponse;
  const [seventyFive, seventyFour, lowLiked, disliked] = ingested.results.map((entry) => entry.id!);
  assert.ok(seventyFive && seventyFour && lowLiked && disliked);

  seedScreening(server, seventyFive, { topicId: topic.id });
  seedJudgment(server, seventyFive, topic.id, { fit: 3, actionable: 3 });
  seedScreening(server, seventyFour, { topicId: topic.id });
  seedJudgment(server, seventyFour, topic.id, { fit: 3, actionable: 3 });
  seedScreening(server, lowLiked, { topicId: topic.id });
  seedJudgment(server, lowLiked, topic.id, { fit: 0, actionable: 0 });

  const up = await fetch(`${server.baseUrl}/api/items/${lowLiked}/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ verdict: "up" }),
  });
  assert.equal(up.status, 200);
  const down = await fetch(`${server.baseUrl}/api/items/${disliked}/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ verdict: "down" }),
  });
  assert.equal(down.status, 200);

  const homeMarkup = renderedMarkup(await (await fetch(`${server.baseUrl}/`)).text());
  assert.ok(homeMarkup.includes("情报"));
  assert.ok(!homeMarkup.includes("新料"), "页面不再出现旧名「新料」");
  assert.ok(homeMarkup.includes("七十五分条目") && homeMarkup.includes("七十四分条目"));
  assert.ok(!homeMarkup.includes("低分点赞条目"), "👍 后的条目离开情报");
  assert.ok(!homeMarkup.includes("点踩条目"), "👎 的条目离开情报");

  const worthMarkup = renderedMarkup(await (await fetch(`${server.baseUrl}/worth`)).text());
  assert.ok(worthMarkup.includes("精选"));
  assert.ok(!worthMarkup.includes("值得读"), "页面不再出现旧名「值得读」");
  assert.ok(worthMarkup.includes("七十五分条目"), "75 分进入精选");
  assert.ok(!worthMarkup.includes("七十四分条目"), "74 分不进入精选");
  assert.ok(worthMarkup.includes("低分点赞条目"), "👍 的低分条目留在精选");
  assert.ok(!worthMarkup.includes("点踩条目"), "👎 的条目不在精选");
  assert.ok(worthMarkup.replace(/<[^>]*>/g, "").includes("75 分"));

  const rejectedMarkup = renderedMarkup(await (await fetch(`${server.baseUrl}/rejected`)).text());
  assert.ok(rejectedMarkup.includes("点踩条目"));
  assert.ok(!rejectedMarkup.includes("七十五分条目"));
  assert.ok(!rejectedMarkup.includes("七十四分条目"));
  assert.ok(!rejectedMarkup.includes("低分点赞条目"));

  const lowered = await fetch(`${server.baseUrl}/api/admin/model-settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pickMinScore: 74 }),
  });
  assert.equal(lowered.status, 200);
  const loweredMarkup = renderedMarkup(await (await fetch(`${server.baseUrl}/worth`)).text());
  assert.ok(loweredMarkup.includes("七十四分条目"), "下调门槛后 74 分立即进入精选");
  assert.ok(loweredMarkup.replace(/<[^>]*>/g, "").includes("74 分"));

  const raised = await fetch(`${server.baseUrl}/api/admin/model-settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pickMinScore: 76 }),
  });
  assert.equal(raised.status, 200);
  const raisedMarkup = renderedMarkup(await (await fetch(`${server.baseUrl}/worth`)).text());
  assert.ok(!raisedMarkup.includes("七十五分条目"), "上调门槛后 75 分立即退出精选");
  assert.ok(raisedMarkup.includes("低分点赞条目"), "👍 条目不受门槛上调影响");
});

async function createTopic(server: TestServer, name: string): Promise<number> {
  const response = await fetch(`${server.baseUrl}/api/admin/topics`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  assert.equal(response.status, 201);
  return ((await response.json()) as { id: number }).id;
}

async function createTag(server: TestServer, topicId: number, name: string): Promise<number> {
  const response = await fetch(`${server.baseUrl}/api/admin/tags`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topicId, name }),
  });
  assert.equal(response.status, 201);
  return ((await response.json()) as { id: number }).id;
}

test("筛选区的标签按主题分组，选中主题只留该组，侧栏主题链接留在当前页", async (t) => {
  const server = await startPagesServer(t);
  const ai = await createTopic(server, "AI 使用");
  const omarchy = await createTopic(server, "Omarchy");
  const fde = await createTag(server, ai, "FDE");
  const agents = await createTag(server, ai, "多 agent 协作");
  await createTag(server, omarchy, "插件生态");

  const groupLabels = (markup: string): string[] =>
    [...markup.matchAll(/role="group" aria-label="([^"]+) 标签"/g)].map((match) => match[1]!);

  const home = renderedMarkup(await (await fetch(`${server.baseUrl}/`)).text());
  assert.deepEqual(groupLabels(home), ["AI 使用", "Omarchy"], "未选主题时每个有标签的主题一组");
  assert.ok(home.includes(">FDE<") && home.includes(">多 agent 协作<") && home.includes(">插件生态<"));
  assert.ok(!home.includes("AI 使用 · FDE"), "分组标题已经给出主题，标签不再带前缀");
  assert.ok(home.includes('aria-label="主题筛选"'), "桌面筛选区有主题入口");
  assert.ok(home.includes('aria-label="标签筛选"'), "标签收进下拉而不是铺满一行");
  assert.ok(home.includes("<details"), "标签下拉用原生 details 折叠");
  assert.ok(home.includes(`href="/?topicId=${ai}&amp;tagId=${fde}"`), "未选主题时点标签还会带上它所属的主题");
  assert.ok(home.includes(`href="/?topicId=${ai}"`), "侧栏主题链接保留情报页");

  const selected = renderedMarkup(
    await (await fetch(`${server.baseUrl}/?topicId=${ai}&tagId=${fde}`)).text(),
  );
  assert.deepEqual(groupLabels(selected), [], "选中主题后不再按主题分组");
  assert.ok(selected.includes(">FDE<") && selected.includes(">多 agent 协作<"));
  assert.ok(!selected.includes(">插件生态<"), "选中主题后只渲染该主题的标签");
  assert.ok(selected.includes(`href="/?topicId=${ai}&amp;tagId=${fde}"`), "标签链接保留主题");
  assert.ok(selected.includes(`href="/?topicId=${ai}&amp;tagId=${agents}"`));
  assert.ok(selected.includes(`href="/?topicId=${ai}"`), "点主题只清标签");

  const worth = renderedMarkup(await (await fetch(`${server.baseUrl}/worth`)).text());
  assert.deepEqual(groupLabels(worth), ["AI 使用", "Omarchy"], "精选页同样分组");
  assert.ok(worth.includes(`href="/worth?topicId=${omarchy}"`), "侧栏主题链接保留精选页");
  const worthSelected = renderedMarkup(
    await (await fetch(`${server.baseUrl}/worth?topicId=${ai}`)).text(),
  );
  assert.ok(worthSelected.includes(">FDE<") && !worthSelected.includes(">插件生态<"), "精选页随主题收窄标签");

  const rejected = renderedMarkup(await (await fetch(`${server.baseUrl}/rejected`)).text());
  assert.deepEqual(groupLabels(rejected), ["AI 使用", "Omarchy"], "落选页同样分组");
  assert.ok(rejected.includes(`href="/rejected?topicId=${omarchy}"`), "侧栏主题链接保留落选页");
  const rejectedSelected = renderedMarkup(
    await (await fetch(`${server.baseUrl}/rejected?topicId=${ai}&tagId=${fde}`)).text(),
  );
  assert.ok(rejectedSelected.includes(">FDE<") && !rejectedSelected.includes(">插件生态<"), "落选页随主题收窄标签");
  assert.ok(rejectedSelected.includes(`href="/rejected?topicId=${ai}&amp;tagId=${fde}"`));
  const rejectedTagOnly = renderedMarkup(
    await (await fetch(`${server.baseUrl}/rejected?tagId=${fde}`)).text(),
  );
  assert.ok(
    rejectedTagOnly.includes(`href="/rejected?tagId=${agents}"`),
    "落选页未选主题时点标签不额外收窄主题",
  );
  const clearTagLink = [...rejectedTagOnly.matchAll(/<a\b[^>]*href="\/rejected"[^>]*>([\s\S]*?)<\/a>/g)].find((match) =>
    match[1]?.includes("全部标签"),
  )?.[0];
  assert.ok(clearTagLink, "选了标签后仍有「全部标签」可以清除");
  const rejectedReason = renderedMarkup(
    await (await fetch(`${server.baseUrl}/rejected?reason=blocked`)).text(),
  );
  assert.ok(
    rejectedReason.includes(`href="/rejected?reason=blocked&amp;topicId=${ai}"`),
    "侧栏切主题时保留落选页的原因筛选",
  );
});

test("手机筛选面板按主题折叠，默认展开当前主题", async (t) => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  t.after(() => vite.close());
  // 面板必须和 Router、渲染器走同一份 Vite 模块图，静态 import 会拿到另一份 React context。
  const { renderFilterSheet } = (await vite.ssrLoadModule("/test/sheet-render.tsx")) as {
    renderFilterSheet: (props: FilterSheetRenderProps) => string;
  };

  const topics = [
    { id: 1, name: "AI 使用", tags: [{ id: 11, name: "FDE" }, { id: 12, name: "多 agent 协作" }] },
    { id: 2, name: "Omarchy", tags: [{ id: 21, name: "插件生态" }] },
  ];
  const render = (topicId: number | null, tagId: number | null): string =>
    renderFilterSheet({ topics, topicId, tagId });

  const current = render(1, null);
  assert.ok(current.includes(">AI 使用</h3>") && current.includes(">Omarchy</h3>"), "每个主题是分组标题");
  assert.ok(current.includes(">FDE<") && current.includes(">多 agent 协作<"));
  assert.ok(!current.includes(">插件生态<"), "未选中的主题默认收起");
  assert.ok(current.includes('aria-label="收起 AI 使用 的标签"'));

  const none = render(null, null);
  assert.ok(!none.includes(">FDE<") && !none.includes(">插件生态<"), "未选主题时全部收起");
  assert.ok(none.includes('aria-label="展开 AI 使用 的标签"'));

  const tagOnly = render(null, 21);
  assert.ok(tagOnly.includes(">插件生态<"), "只带 tagId 时展开标签所属主题");
  assert.ok(tagOnly.includes('aria-label="收起 Omarchy 的标签"'));
});

test("搜索按标题和简介过滤、回填输入框，筛选链接保留 q，清除后恢复全量", async (t) => {
  const server = await startPagesServer(t);
  const topic = await createTopic(server, "搜索页主题");
  const tag = await createTag(server, topic, "搜索页标签");

  const pushed = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "bilibili",
      items: [
        {
          title: "Alpha 标题命中",
          url: `https://example.com/${randomUUID()}`,
          publishedAt: daysAgoIso(3),
          tagIds: [tag],
        },
        {
          title: "只有简介命中",
          summary: "这里也提到 alpha",
          url: `https://example.com/${randomUUID()}`,
          publishedAt: daysAgoIso(2),
          tagIds: [tag],
        },
        {
          title: "完全无关",
          summary: "beta",
          url: `https://example.com/${randomUUID()}`,
          publishedAt: daysAgoIso(1),
          tagIds: [tag],
        },
      ],
    }),
  });
  assert.equal(pushed.status, 200);

  const response = await fetch(`${server.baseUrl}/?q=alpha`);
  assert.equal(response.status, 200);
  const markup = renderedMarkup(await response.text());
  const input = markup.match(/<input\b[^>]*name="q"[^>]*>/)?.[0];
  assert.ok(input, "页面有搜索输入框");
  assert.match(input, /value="alpha"/, "搜索框回填当前关键词");
  assert.ok(markup.includes("Alpha 标题命中"), "标题命中");
  assert.ok(markup.includes("只有简介命中"), "简介命中");
  assert.ok(!markup.includes("完全无关"), "不匹配的条目不出现");
  assert.ok(markup.includes('aria-label="搜索（已输入关键词）"'), "手机顶栏搜索入口显示已输入状态");

  const chip = markup.match(/<a\b[^>]*aria-label="取消搜索：alpha"[^>]*>/)?.[0];
  assert.ok(chip, "有可清除的搜索胶囊");
  assert.equal(chip.match(/href="([^"]*)"/)?.[1], "/", "只有搜索时，清除链接回到列表根路径");

  const filtered = renderedMarkup(
    await (await fetch(`${server.baseUrl}/?q=alpha&topicId=${topic}`)).text(),
  );
  assert.ok(filtered.includes(`href="/?topicId=${topic}&amp;q=alpha"`), "「全部标签」链接保留 q");
  assert.ok(
    filtered.includes(`href="/?topicId=${topic}&amp;tagId=${tag}&amp;q=alpha"`),
    "标签链接保留 q",
  );
  const filteredChip = filtered.match(/<a\b[^>]*aria-label="取消搜索：alpha"[^>]*>/)?.[0];
  assert.ok(filteredChip);
  const filteredChipHref = filteredChip.match(/href="([^"]*)"/)?.[1];
  assert.equal(filteredChipHref, `/?topicId=${topic}`, "清除搜索保留主题筛选");

  const cleared = renderedMarkup(await (await fetch(`${server.baseUrl}${filteredChipHref}`)).text());
  assert.ok(cleared.includes("Alpha 标题命中") && cleared.includes("完全无关"), "清除搜索后恢复全量");
  assert.ok(!cleared.includes('aria-label="取消搜索：alpha"'));
});

test("搜索无结果与筛选无结果的空状态文案不同，并给出对应的清除入口", async (t) => {
  const server = await startPagesServer(t);
  const emptyTopic = await createTopic(server, "没有条目的主题");

  const pushed = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "bilibili",
      items: [{ title: "存在的条目", url: `https://example.com/${randomUUID()}` }],
    }),
  });
  assert.equal(pushed.status, 200);

  const searchEmpty = renderedMarkup(
    await (await fetch(`${server.baseUrl}/?q=${encodeURIComponent("绝对不存在的词")}`)).text(),
  );
  assert.ok(searchEmpty.includes("没有找到「绝对不存在的词」"), "搜索无结果文案带关键词");
  assert.ok(searchEmpty.includes("换一个关键词，或清除搜索。"));
  assert.ok(!searchEmpty.includes("当前筛选下还没有情报"), "搜索无结果不套用筛选空状态");
  const clearSearch = searchEmpty.match(/<a\b[^>]*>清除搜索<\/a>/)?.[0];
  assert.ok(clearSearch, "空状态提供清除搜索");
  assert.equal(clearSearch.match(/href="([^"]*)"/)?.[1], "/", "无其它筛选时回到列表根路径");

  const filterEmpty = renderedMarkup(
    await (await fetch(`${server.baseUrl}/?topicId=${emptyTopic}`)).text(),
  );
  assert.ok(filterEmpty.includes("当前筛选下还没有情报"));
  assert.ok(!filterEmpty.includes("没有找到"), "筛选无结果不显示搜索文案");
  assert.ok(filterEmpty.includes("换一个主题或标签试试。"));
  assert.ok(filterEmpty.match(/<a\b[^>]*>清除筛选<\/a>/), "空状态提供清除筛选");
});

test("/worth 与 /rejected 也回填并过滤，超长 q 被截断", async (t) => {
  const server = await startPagesServer(t);

  const pushed = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "bilibili",
      items: [
        { title: "精选共同词", url: `https://example.com/${randomUUID()}` },
        { title: "精选无关词", url: `https://example.com/${randomUUID()}` },
        { title: "落选共同词", url: `https://example.com/${randomUUID()}` },
        { title: "落选无关词", url: `https://example.com/${randomUUID()}` },
      ],
    }),
  });
  assert.equal(pushed.status, 200);
  const ingested = (await pushed.json()) as IngestResponse;
  const [worthHit, worthOther, rejectedHit, rejectedOther] = ingested.results.map((entry) => entry.id!);
  assert.ok(worthHit && worthOther && rejectedHit && rejectedOther);

  const feedback = async (id: number, verdict: "up" | "down"): Promise<void> => {
    const response = await fetch(`${server.baseUrl}/api/items/${id}/feedback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ verdict }),
    });
    assert.equal(response.status, 200);
  };
  await feedback(worthHit, "up");
  await feedback(worthOther, "up");
  await feedback(rejectedHit, "down");
  await feedback(rejectedOther, "down");

  const query = (value: string): string => new URLSearchParams({ q: value }).toString();
  const worth = await fetch(`${server.baseUrl}/worth?${query("精选共同词")}`);
  assert.equal(worth.status, 200);
  const worthMarkup = renderedMarkup(await worth.text());
  const worthInput = worthMarkup.match(/<input\b[^>]*name="q"[^>]*>/)?.[0];
  assert.ok(worthInput);
  assert.match(worthInput, /value="精选共同词"/, "精选页回填 q");
  assert.ok(worthMarkup.includes("精选共同词"));
  assert.ok(!worthMarkup.includes("精选无关词"));

  const rejected = await fetch(`${server.baseUrl}/rejected?${query("落选共同词")}`);
  assert.equal(rejected.status, 200);
  const rejectedMarkup = renderedMarkup(await rejected.text());
  const rejectedInput = rejectedMarkup.match(/<input\b[^>]*name="q"[^>]*>/)?.[0];
  assert.ok(rejectedInput);
  assert.match(rejectedInput, /value="落选共同词"/, "落选页回填 q");
  assert.ok(rejectedMarkup.includes("落选共同词"));
  assert.ok(!rejectedMarkup.includes("落选无关词"));
  assert.ok(rejectedMarkup.includes('aria-label="取消搜索：落选共同词"'), "落选页也有搜索胶囊");

  const long = "a".repeat(150);
  const longResponse = await fetch(`${server.baseUrl}/?${query(long)}`);
  assert.equal(longResponse.status, 200, "超长 q 不报 500");
  const longMarkup = renderedMarkup(await longResponse.text());
  const longInput = longMarkup.match(/<input\b[^>]*name="q"[^>]*>/)?.[0];
  assert.ok(longInput);
  assert.equal(longInput.match(/value="([^"]*)"/)?.[1]?.length, 100, "超长 q 截断到 100");
  assert.ok(longMarkup.includes(`没有找到「${"a".repeat(100)}」`));
});

test("稍后读只列收藏条目并按采集日期分组，空状态、导航和收藏按钮状态正确", async (t) => {
  const server = await startPagesServer(t);
  const topic = await createTopic(server, "稍后读主题");
  const tag = await createTag(server, topic, "稍后读标签");

  const pushed = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "bilibili",
      items: [
        { title: "收藏新条目", url: `https://example.com/${randomUUID()}`, publishedAt: daysAgoIso(1), tagIds: [tag] },
        { title: "收藏旧条目", url: `https://example.com/${randomUUID()}`, publishedAt: daysAgoIso(2), tagIds: [tag] },
        { title: "未收藏条目", url: `https://example.com/${randomUUID()}`, publishedAt: daysAgoIso(3), tagIds: [tag] },
      ],
    }),
  });
  assert.equal(pushed.status, 200);
  const ingested = (await pushed.json()) as IngestResponse;
  const [savedNew, savedOld, unsaved] = ingested.results.map((entry) => entry.id!);
  assert.ok(savedNew && savedOld && unsaved);
  setFirstSeenAt(server, [
    { id: savedNew, firstSeenAt: "2026-12-14T02:00:00.000Z" }, // 北京 12-14 10:00
    { id: savedOld, firstSeenAt: "2026-12-13T15:30:00.000Z" }, // 北京 12-13 23:30
    { id: unsaved, firstSeenAt: "2026-12-14T03:00:00.000Z" },
  ]);

  // 空状态、标题和桌面/手机两处导航入口。
  const empty = await fetch(`${server.baseUrl}/saved`);
  assert.equal(empty.status, 200);
  const emptyMarkup = renderedMarkup(await empty.text());
  assert.ok(emptyMarkup.includes("还没有收藏"));
  assert.ok(emptyMarkup.includes('href="/"'));
  const backHome = emptyMarkup.match(/<a[^>]*href="\/"[^>]*>去看情报<\/a>/)?.[0];
  assert.ok(backHome, "空状态提供回情报页的链接");
  assert.ok(emptyMarkup.includes("<title>稍后读 · Glean</title>"));
  const navLinks = [...emptyMarkup.matchAll(/<a[^>]*href="\/saved"[^>]*>[\s\S]*?<\/a>/g)].map((match) => match[0]);
  assert.equal(navLinks.length, 2, "桌面侧栏和手机底部导航都有稍后读");
  assert.ok(navLinks.every((link) => link.includes("稍后读")));
  assert.ok(navLinks.some((link) => link.includes('aria-current="page"')), "当前页导航高亮");

  // 一条走接口收藏，一条走页面表单收藏（模拟卡片上的就地提交）。
  const apiBookmark = await fetch(`${server.baseUrl}/api/items/${savedNew}/bookmark`, { method: "POST" });
  assert.equal(apiBookmark.status, 200);
  // index 路由的表单地址由 React Router 附加 ?index，直接 POST 到 "/" 会落到 root。
  const pageBookmark = await fetch(`${server.baseUrl}/?index`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ intent: "bookmark", itemId: String(savedOld) }),
  });
  assert.equal(pageBookmark.status, 200);
  const savedOldDetail = (await (await fetch(`${server.baseUrl}/api/items/${savedOld}`)).json()) as {
    item: { bookmarked: boolean };
  };
  assert.equal(savedOldDetail.item.bookmarked, true);

  const homeMarkup = renderedMarkup(await (await fetch(`${server.baseUrl}/`)).text());
  const unsavedCard = homeMarkup.split("<article").slice(1).find((card) => card.includes("未收藏条目"));
  assert.ok(unsavedCard);
  assert.ok(unsavedCard.includes('aria-label="收藏"') && unsavedCard.includes('aria-pressed="false"'));
  const savedNewCard = homeMarkup.split("<article").slice(1).find((card) => card.includes("收藏新条目"));
  assert.ok(savedNewCard);
  assert.ok(savedNewCard.includes('aria-label="已收藏"') && savedNewCard.includes('aria-pressed="true"'));

  const savedResponse = await fetch(`${server.baseUrl}/saved`);
  assert.equal(savedResponse.status, 200);
  const savedMarkup = renderedMarkup(await savedResponse.text());
  assert.ok(savedMarkup.includes("收藏新条目") && savedMarkup.includes("收藏旧条目"));
  assert.ok(!savedMarkup.includes("未收藏条目"), "未收藏条目不出现在稍后读");
  const day14 = savedMarkup.match(/<section aria-label="12月14日"[\s\S]*?<\/section>/)?.[0];
  const day13 = savedMarkup.match(/<section aria-label="12月13日"[\s\S]*?<\/section>/)?.[0];
  assert.ok(day14?.includes("收藏新条目"));
  assert.ok(day13?.includes("收藏旧条目"));
  assert.ok(savedMarkup.indexOf('aria-label="12月14日"') < savedMarkup.indexOf('aria-label="12月13日"'));
  assert.ok(day14?.includes("稍后读主题"), "卡片带主题徽章");
  assert.ok(day14?.includes("反馈"), "卡片带反馈入口");
  assert.ok(day14?.includes('aria-label="已收藏"') && day14?.includes('aria-pressed="true"'));

  // 详情页同一收藏入口：状态来自 bookmarked，提交后切回未收藏。
  const detailTrue = renderedMarkup(await (await fetch(`${server.baseUrl}/items/${savedNew}`)).text());
  assert.ok(detailTrue.includes('aria-label="已收藏"') && detailTrue.includes('aria-pressed="true"'));
  const detailToggle = await fetch(`${server.baseUrl}/items/${savedNew}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ intent: "bookmark" }),
  });
  assert.equal(detailToggle.status, 200);
  const detailFalse = renderedMarkup(await (await fetch(`${server.baseUrl}/items/${savedNew}`)).text());
  assert.ok(detailFalse.includes('aria-label="收藏"') && detailFalse.includes('aria-pressed="false"'));

  // 卡片上的反馈入口提交到 /saved；👎 淘汰条目后收藏仍在稍后读。
  const downOnSaved = await fetch(`${server.baseUrl}/saved`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ itemId: String(savedOld), verdict: "down", reason: "先存着" }),
  });
  assert.equal(downOnSaved.status, 200);
  const savedAfterDown = renderedMarkup(await (await fetch(`${server.baseUrl}/saved`)).text());
  assert.ok(savedAfterDown.includes("收藏旧条目"), "被 👎 淘汰后收藏仍在稍后读");
  const downDetail = (await (await fetch(`${server.baseUrl}/api/items/${savedOld}`)).json()) as {
    item: { bookmarked: boolean; rejectionReason: string | null; feedback: { verdict: string } | null };
  };
  assert.equal(downDetail.item.rejectionReason, "disliked");
  assert.equal(downDetail.item.bookmarked, true);
  assert.equal(downDetail.item.feedback?.verdict, "down");

  // 在 /saved 上取消收藏后条目立刻离开列表。
  const savedToggle = await fetch(`${server.baseUrl}/saved`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ intent: "bookmark", itemId: String(savedOld) }),
  });
  assert.equal(savedToggle.status, 200);
  const savedEmptyAgain = renderedMarkup(await (await fetch(`${server.baseUrl}/saved`)).text());
  assert.ok(!savedEmptyAgain.includes("收藏旧条目"));
  assert.ok(savedEmptyAgain.includes("还没有收藏"));
});

test("主题切换有自动（跟随系统）、浅色、深色三档，服务端默认选中自动档", async (t) => {
  const server = await startPagesServer(t);
  const markup = renderedMarkup(await (await fetch(`${server.baseUrl}/`)).text());

  const groups = [...markup.matchAll(/<div[^>]*role="radiogroup"[^>]*aria-label="主题"[^>]*>[\s\S]*?<\/div>/g)].map(
    (match) => match[0],
  );
  assert.ok(groups.length > 0, "页面应渲染主题切换器");

  const labels = ["自动（跟随系统）", "浅色", "深色"];
  for (const group of groups) {
    const radios = [...group.matchAll(/<button[^>]*role="radio"[^>]*>[\s\S]*?<\/button>/g)].map((match) => match[0]);
    assert.equal(radios.length, 3, "主题切换应有三个选项");
    labels.forEach((label, i) => {
      const radio = radios[i]!;
      assert.ok(radio.includes(`aria-label="${label}"`), `选项 ${label} 缺少 aria-label`);
      assert.ok(radio.includes(`title="${label}"`), `选项 ${label} 缺少 title`);
      assert.ok(radio.includes(`<span class="sr-only">${label}</span>`), `选项 ${label} 缺少读屏文案`);
      assert.ok(
        radio.includes(`aria-checked="${label === labels[0] ? "true" : "false"}"`),
        `服务端默认只选中自动档，实际 ${label} 选中态不对`,
      );
    });
  }
});

test("详情页 loader 标已读，卡片用底色与标题色区分已读，标题外链带标记", async (t) => {
  const server = await startPagesServer(t);
  const readUrl = `https://example.com/${randomUUID()}`;
  const unreadUrl = `https://example.com/${randomUUID()}`;
  const pushed = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "x",
      items: [
        { title: "已读条目", url: readUrl },
        { title: "未读条目", url: unreadUrl },
      ],
    }),
  });
  assert.equal(pushed.status, 200);
  const ingested = (await pushed.json()) as IngestResponse;
  const [readId, unreadId] = ingested.results.map((entry) => entry.id!);
  assert.ok(readId && unreadId);

  const mark = await fetch(`${server.baseUrl}/api/items/${readId}/read`, { method: "POST" });
  assert.equal(mark.status, 200);

  const home = renderedMarkup(await (await fetch(`${server.baseUrl}/`)).text());
  const cards = home.split("<article").slice(1);
  const readCard = cards.find((card) => card.includes("已读条目"));
  const unreadCard = cards.find((card) => card.includes("未读条目"));
  assert.ok(readCard && unreadCard);

  assert.ok(readCard.includes("bg-read-bg"), "已读卡片带已读底色类");
  assert.ok(readCard.includes("card-read"), "桌面已读卡片用 card-read 覆盖卡片底色");
  assert.ok(readCard.includes("text-read-ink"), "已读标题用 read-ink，深色下弱化");
  assert.ok(readCard.includes('<span class="sr-only">已读</span>'), "已读有读屏提示");
  assert.ok(!unreadCard.includes("bg-read-bg"), "未读卡片不带已读底色");
  assert.ok(!unreadCard.includes("card-read"));
  assert.ok(!unreadCard.includes("text-read-ink"));
  assert.ok(!unreadCard.includes('<span class="sr-only">已读</span>'));

  assert.ok(
    readCard.includes(`href="${readUrl}" target="_blank" rel="noopener noreferrer" data-mark-read="${readId}"`),
    "标题外链带已读标记，点击时先 POST 已读再照常跳转",
  );
  assert.ok(
    unreadCard.includes(`href="${unreadUrl}" target="_blank" rel="noopener noreferrer" data-mark-read="${unreadId}"`),
  );

  // 稍后读复用同一张卡片，read 字段同样来自 readSavedFeed。
  for (const id of [readId, unreadId]) {
    assert.equal((await fetch(`${server.baseUrl}/api/items/${id}/bookmark`, { method: "POST" })).status, 200);
  }
  const savedMarkup = renderedMarkup(await (await fetch(`${server.baseUrl}/saved`)).text());
  const savedCards = savedMarkup.split("<article").slice(1);
  const savedReadCard = savedCards.find((card) => card.includes("已读条目"));
  const savedUnreadCard = savedCards.find((card) => card.includes("未读条目"));
  assert.ok(savedReadCard?.includes("bg-read-bg") && savedReadCard.includes("text-read-ink"));
  assert.ok(savedUnreadCard && !savedUnreadCard.includes("bg-read-bg"));

  // 整卡进详情由 loader 标已读：进过详情后返回列表，该条变为已读样式。
  const detail = await fetch(`${server.baseUrl}/items/${unreadId}`);
  assert.equal(detail.status, 200);
  assert.ok(renderedMarkup(await detail.text()).includes("未读条目"));
  const detailAfter = await fetch(`${server.baseUrl}/api/items/${unreadId}`);
  const detailBody = (await detailAfter.json()) as { item: { read: boolean } };
  assert.equal(detailBody.item.read, true, "进详情页后该条 read=true");

  const homeAfter = renderedMarkup(await (await fetch(`${server.baseUrl}/`)).text());
  const unreadCardAfter = homeAfter.split("<article").slice(1).find((card) => card.includes("未读条目"));
  assert.ok(unreadCardAfter?.includes("bg-read-bg"), "返回列表后该条显示已读底色");
});

test("列表首屏只渲染并内嵌 30 条，页面底部提供用游标加载更多", async (t) => {
  const server = await startPagesServer(t);

  const pushed = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "x",
      items: Array.from({ length: 35 }, (_, index) => ({
        title: `首屏分页 ${String(index).padStart(2, "0")}`,
        url: `https://example.com/${randomUUID()}`,
      })),
    }),
  });
  assert.equal(pushed.status, 200);
  const ids = ((await pushed.json()) as IngestResponse).results.map((entry) => entry.id!);
  setFirstSeenAt(
    server,
    ids.map((id, index) => ({
      id,
      firstSeenAt: new Date(Date.UTC(2026, 11, 14, 0, index, 0)).toISOString(),
    })),
  );

  const response = await fetch(`${server.baseUrl}/`);
  assert.equal(response.status, 200);
  const html = await response.text();
  const markup = renderedMarkup(html);
  assert.equal(markup.split("<article").length - 1, 30, "SSR 只渲染首页 30 张卡片");
  assert.ok(markup.includes("首屏分页 34"), "最新条目在第一页");
  assert.ok(!markup.includes("首屏分页 04"), "第 31 条及之后留给加载更多");
  assert.ok(markup.includes("加载更多"), "还有更多时显示加载更多按钮");
  assert.ok(markup.includes("card-lazy"), "卡片带 content-visibility 懒渲染类");

  const cursor = (await (await fetch(`${server.baseUrl}/api/feed?limit=30`)).json()) as {
    nextCursor: string | null;
  };
  assert.ok(cursor.nextCursor);
  const next = await fetch(`${server.baseUrl}/api/feed?cursor=${encodeURIComponent(cursor.nextCursor)}`);
  assert.equal(next.status, 200);
  const nextBody = (await next.json()) as { items: { title: string }[]; nextCursor: string | null };
  assert.equal(nextBody.items.length, 5);
  assert.equal(nextBody.nextCursor, null);
  assert.ok(nextBody.items.some((entry) => entry.title === "首屏分页 04"));
});
