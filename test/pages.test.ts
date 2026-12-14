import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createRequestHandler, type ServerBuild } from "react-router";
import { createServer } from "vite";
import { startTestServer } from "./helpers.ts";

const TOKEN = "pages-test-token";

interface IngestResponse {
  results: { id: number | null }[];
}

/** 页面 SSR 会把 loader 数据嵌进 <script>；这里只看真正渲染出来的标记。 */
function renderedMarkup(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/g, "");
}

test("卡片标题是原文外链、整卡可点进详情并显示推荐理由；详情页不再显示全文和字幕", async (t) => {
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
