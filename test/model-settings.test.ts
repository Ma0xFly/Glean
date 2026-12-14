import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_MODEL_SCORING_PROMPT,
  DEFAULT_MODEL_SCREENING_PROMPT,
  DEFAULT_MODEL_SETTINGS,
  MODEL_SETTING_KEYS,
} from "../src/server/model-settings.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

interface JsonResult<T> {
  status: number;
  body: T;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<JsonResult<T>> {
  const response = await fetch(url, init);
  return { status: response.status, body: (await response.json()) as T };
}

async function getSettings(server: TestServer): Promise<Record<string, unknown>> {
  const response = await requestJson<Record<string, unknown>>(`${server.baseUrl}/api/admin/model-settings`);
  assert.equal(response.status, 200);
  return response.body;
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

function withDb<T>(server: TestServer, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(server.dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return work(db);
  } finally {
    db.close();
  }
}

test("模型设置接口返回默认值、版本和提示词", async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  const settings = await getSettings(server);
  assert.deepEqual(settings, DEFAULT_MODEL_SETTINGS);
  assert.equal(settings.screeningPromptVersion, 1);
  assert.equal(settings.scoringPromptVersion, 2);
  assert.equal(settings.isAdMax, 0.5);
  assert.equal(settings.fitMin, 2);
  assert.equal(settings.actionableMin, 1);
  assert.equal(settings.scoreWeight, 0.7);
  assert.equal(settings.freshnessWeight, 0.3);
  assert.equal(settings.freshnessHalfLifeDays, 14);
  assert.equal(settings.pickMinScore, 75);
  assert.equal(settings.holdoutEvaluationCount, 0);
  assert.match(DEFAULT_MODEL_SCREENING_PROMPT, /不判断质量、真假、热度或口味/);
  assert.match(DEFAULT_MODEL_SCREENING_PROMPT, /广告必须有正面依据/);
  assert.match(DEFAULT_MODEL_SCREENING_PROMPT, /素材由外部提供/);
  assert.match(DEFAULT_MODEL_SCORING_PROMPT, /贴合兴趣/);
  assert.match(DEFAULT_MODEL_SCORING_PROMPT, /可照做/);
  assert.match(DEFAULT_MODEL_SCORING_PROMPT, /推荐语/);
  assert.match(DEFAULT_MODEL_SCORING_PROMPT, /"recommendation"/);

  const keys = Object.values(MODEL_SETTING_KEYS);
  assert.deepEqual([...keys].sort(), [
    "holdout_evaluation_count",
    "model_scoring_prompt",
    "model_scoring_prompt_version",
    "model_screening_prompt",
    "model_screening_prompt_version",
    "pick_min_score",
    "score_weight",
    "threshold_actionable_min",
    "threshold_fit_min",
    "threshold_is_ad_max",
    "freshness_half_life_days",
    "freshness_weight",
  ].sort());
});

test("PUT 保存全部可调设置；每带一次提示词升一版，留出集计数键被拒", async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  const updated = await putSettings(server, {
    screeningPrompt: "自定义初筛提示词",
    scoringPrompt: "自定义打分提示词",
    isAdMax: 0.6,
    fitMin: 3,
    actionableMin: 2,
    scoreWeight: 0.8,
    freshnessWeight: 0.2,
    freshnessHalfLifeDays: 7,
    pickMinScore: 80,
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.screeningPrompt, "自定义初筛提示词");
  assert.equal(updated.body.screeningPromptVersion, 2);
  assert.equal(updated.body.scoringPrompt, "自定义打分提示词");
  assert.equal(updated.body.scoringPromptVersion, 3);
  assert.equal(updated.body.isAdMax, 0.6);
  assert.equal(updated.body.fitMin, 3);
  assert.equal(updated.body.actionableMin, 2);
  assert.equal(updated.body.scoreWeight, 0.8);
  assert.equal(updated.body.freshnessWeight, 0.2);
  assert.equal(updated.body.freshnessHalfLifeDays, 7);
  assert.equal(updated.body.pickMinScore, 80);
  assert.equal(updated.body.holdoutEvaluationCount, 0);
  assert.equal(Object.keys(updated.body).length, 12);
  assert.deepEqual(await getSettings(server), updated.body);

  // 同样内容也升版本：一次保存算一版；只改阈值不带提示词不升。
  const same = await putSettings(server, { screeningPrompt: "自定义初筛提示词" });
  assert.equal(same.status, 200);
  assert.equal(same.body.screeningPromptVersion, 3);
  const changed = await putSettings(server, { screeningPrompt: "另一版初筛提示词" });
  assert.equal(changed.body.screeningPromptVersion, 4);
  assert.equal(changed.body.screeningPrompt, "另一版初筛提示词");
  assert.equal(changed.body.scoringPromptVersion, 3);
  const thresholdOnly = await putSettings(server, { fitMin: 2 });
  assert.equal(thresholdOnly.body.screeningPromptVersion, 4);
  assert.equal(thresholdOnly.body.scoringPromptVersion, 3);
  assert.equal(thresholdOnly.body.pickMinScore, 80);

  const minPick = await putSettings(server, { pickMinScore: 0 });
  assert.equal(minPick.status, 200);
  assert.equal(minPick.body.pickMinScore, 0);
  const maxPick = await putSettings(server, { pickMinScore: 100 });
  assert.equal(maxPick.status, 200);
  assert.equal(maxPick.body.pickMinScore, 100);

  // 计数只能由评测脚本递增；公开 PUT 不能把已用次数改小或清零。
  const counted = await putSettings(server, { holdoutEvaluationCount: 4 });
  assert.equal(counted.status, 400);
  assert.equal(counted.body.error, "invalid_request");
  assert.match(String(counted.body.message), /Unrecognized key/i);
  assert.equal((await getSettings(server)).holdoutEvaluationCount, 0);
});

test("库里的坏值经接口读回默认，坏 patch 返回 400", async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  withDb(server, (db) => {
    const write = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)");
    write.run("model_screening_prompt", "   ");
    write.run("model_screening_prompt_version", "abc");
    write.run("model_scoring_prompt", "");
    write.run("model_scoring_prompt_version", "0");
    write.run("threshold_is_ad_max", "2");
    write.run("threshold_fit_min", "9");
    write.run("threshold_actionable_min", "1.5");
    write.run("score_weight", "-1");
    write.run("freshness_weight", "0.3");
    write.run("freshness_half_life_days", "0");
    write.run("pick_min_score", "101");
    write.run("holdout_evaluation_count", "-3");
  });

  const settings = await getSettings(server);
  assert.equal(settings.screeningPrompt, DEFAULT_MODEL_SETTINGS.screeningPrompt);
  assert.equal(settings.screeningPromptVersion, 1);
  assert.equal(settings.scoringPrompt, DEFAULT_MODEL_SETTINGS.scoringPrompt);
  assert.equal(settings.scoringPromptVersion, 2);
  assert.equal(settings.isAdMax, 0.5);
  assert.equal(settings.fitMin, 2);
  assert.equal(settings.actionableMin, 1);
  assert.equal(settings.scoreWeight, 0.7);
  assert.equal(settings.freshnessWeight, 0.3);
  assert.equal(settings.freshnessHalfLifeDays, 14);
  assert.equal(settings.pickMinScore, 75);
  assert.equal(settings.holdoutEvaluationCount, 0);

  // 空串不是合法数字，不能因为 Number("") === 0 就当成有效值。
  withDb(server, (db) => {
    db.prepare(
      "UPDATE settings SET value = '' WHERE key IN ('threshold_is_ad_max', 'threshold_fit_min', 'pick_min_score')",
    ).run();
  });
  const empty = await getSettings(server);
  assert.equal(empty.isAdMax, 0.5);
  assert.equal(empty.fitMin, 2);
  assert.equal(empty.pickMinScore, 75);

  const badCases: [Record<string, unknown>, RegExp][] = [
    [{ isAdMax: 2 }, /广告概率阈值/],
    [{ screeningPrompt: "   " }, /初筛提示词不能为空/],
    [{ screeningPrompt: "" }, /初筛提示词不能为空/],
    [{ fitMin: 1.5 }, /贴合兴趣达标线/],
    [{ actionableMin: 4 }, /可照做达标线/],
    [{ pickMinScore: 1.5 }, /精选门槛必须是整数/],
    [{ pickMinScore: -1 }, /精选门槛不能小于 0/],
    [{ pickMinScore: 101 }, /精选门槛不能大于 100/],
    [{ freshnessHalfLifeDays: 0 }, /新鲜度半衰期/],
    [{ scoreWeight: 0.8 }, /打分权重与新鲜度权重之和必须为 1/],
    [{ unknownKey: 1 }, /Unrecognized key/i],
  ];
  for (const [body, message] of badCases) {
    const response = await putSettings(server, body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(response.body.error, "invalid_request");
    assert.match(String(response.body.message), message);
  }
});
