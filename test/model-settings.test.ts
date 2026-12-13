import assert from "node:assert/strict";
import test from "node:test";
import { openDatabase } from "../src/server/db.ts";
import {
  DEFAULT_MODEL_SCORING_PROMPT,
  DEFAULT_MODEL_SCREENING_PROMPT,
  DEFAULT_MODEL_SETTINGS,
  MODEL_SETTING_KEYS,
  readModelSettings,
  updateModelSettings,
} from "../src/server/model-settings.ts";

test("模型设置的默认值、键名和提示词都按契约给出", () => {
  const db = openDatabase(":memory:");
  try {
    assert.deepEqual(readModelSettings(db), DEFAULT_MODEL_SETTINGS);
    assert.equal(DEFAULT_MODEL_SETTINGS.screeningPromptVersion, 1);
    assert.equal(DEFAULT_MODEL_SETTINGS.scoringPromptVersion, 1);
    assert.equal(DEFAULT_MODEL_SETTINGS.isAdMax, 0.5);
    assert.equal(DEFAULT_MODEL_SETTINGS.fitMin, 2);
    assert.equal(DEFAULT_MODEL_SETTINGS.actionableMin, 1);
    assert.equal(DEFAULT_MODEL_SETTINGS.scoreWeight, 0.7);
    assert.equal(DEFAULT_MODEL_SETTINGS.freshnessWeight, 0.3);
    assert.equal(DEFAULT_MODEL_SETTINGS.freshnessHalfLifeDays, 14);
    assert.equal(DEFAULT_MODEL_SETTINGS.holdoutEvaluationCount, 0);
    assert.match(DEFAULT_MODEL_SCREENING_PROMPT, /不要判断质量、真假、热度或口味/);
    assert.match(DEFAULT_MODEL_SCREENING_PROMPT, /广告必须有正面依据/);
    assert.match(DEFAULT_MODEL_SCREENING_PROMPT, /素材由外部提供/);
    assert.match(DEFAULT_MODEL_SCORING_PROMPT, /贴合兴趣/);
    assert.match(DEFAULT_MODEL_SCORING_PROMPT, /可照做/);

    const keys = Object.values(MODEL_SETTING_KEYS);
    assert.deepEqual([...keys].sort(), [
      "holdout_evaluation_count",
      "model_scoring_prompt",
      "model_scoring_prompt_version",
      "model_screening_prompt",
      "model_screening_prompt_version",
      "score_weight",
      "threshold_actionable_min",
      "threshold_fit_min",
      "threshold_is_ad_max",
      "freshness_half_life_days",
      "freshness_weight",
    ].sort());
  } finally {
    db.close();
  }
});

test("保存模型设置会写入全部键；每带一次提示词就升一版", () => {
  const db = openDatabase(":memory:");
  try {
    const updated = updateModelSettings(db, {
      screeningPrompt: "自定义初筛提示词",
      scoringPrompt: "自定义打分提示词",
      isAdMax: 0.6,
      fitMin: 3,
      actionableMin: 2,
      scoreWeight: 0.8,
      freshnessWeight: 0.2,
      freshnessHalfLifeDays: 7,
      holdoutEvaluationCount: 4,
    });
    assert.equal(updated.screeningPrompt, "自定义初筛提示词");
    assert.equal(updated.screeningPromptVersion, 2);
    assert.equal(updated.scoringPrompt, "自定义打分提示词");
    assert.equal(updated.scoringPromptVersion, 2);
    assert.equal(updated.isAdMax, 0.6);
    assert.equal(updated.fitMin, 3);
    assert.equal(updated.actionableMin, 2);
    assert.equal(updated.scoreWeight, 0.8);
    assert.equal(updated.freshnessWeight, 0.2);
    assert.equal(updated.freshnessHalfLifeDays, 7);
    assert.equal(updated.holdoutEvaluationCount, 4);
    assert.deepEqual(readModelSettings(db), updated);

    // 同样内容也升版本：一次保存算一版；只改阈值不带提示词不升。
    const same = updateModelSettings(db, { screeningPrompt: "自定义初筛提示词" });
    assert.equal(same.screeningPromptVersion, 3);
    const changed = updateModelSettings(db, { screeningPrompt: "另一版初筛提示词" });
    assert.equal(changed.screeningPromptVersion, 4);
    assert.equal(changed.screeningPrompt, "另一版初筛提示词");
    assert.equal(changed.scoringPromptVersion, 2);
    const thresholdOnly = updateModelSettings(db, { fitMin: 2 });
    assert.equal(thresholdOnly.screeningPromptVersion, 4);
    assert.equal(thresholdOnly.scoringPromptVersion, 2);

    const stored = db.prepare("SELECT key, value FROM settings ORDER BY key").all() as {
      key: string;
      value: string;
    }[];
    assert.equal(stored.length, 11);
    const byKey = new Map(stored.map((row) => [row.key, row.value]));
    assert.equal(byKey.get("threshold_is_ad_max"), "0.6");
    assert.equal(byKey.get("model_screening_prompt_version"), "4");
  } finally {
    db.close();
  }
});

test("库里的坏值逐键回默认，坏 patch 被 zod 拒绝", () => {
  const db = openDatabase(":memory:");
  try {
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
    write.run("holdout_evaluation_count", "-3");

    const settings = readModelSettings(db);
    assert.equal(settings.screeningPrompt, DEFAULT_MODEL_SETTINGS.screeningPrompt);
    assert.equal(settings.screeningPromptVersion, 1);
    assert.equal(settings.scoringPrompt, DEFAULT_MODEL_SETTINGS.scoringPrompt);
    assert.equal(settings.scoringPromptVersion, 1);
    assert.equal(settings.isAdMax, 0.5);
    assert.equal(settings.fitMin, 2);
    assert.equal(settings.actionableMin, 1);
    assert.equal(settings.scoreWeight, 0.7);
    assert.equal(settings.freshnessWeight, 0.3);
    assert.equal(settings.freshnessHalfLifeDays, 14);
    assert.equal(settings.holdoutEvaluationCount, 0);

    // 空串不是合法数字，不能因为 Number("") === 0 就当成有效值。
    db.prepare("UPDATE settings SET value = '' WHERE key IN ('threshold_is_ad_max', 'threshold_fit_min')").run();
    const empty = readModelSettings(db);
    assert.equal(empty.isAdMax, 0.5);
    assert.equal(empty.fitMin, 2);

    assert.throws(() => updateModelSettings(db, { isAdMax: 2 }), /广告概率阈值/);
    assert.throws(() => updateModelSettings(db, { screeningPrompt: "   " }), /初筛提示词不能为空/);
    assert.throws(() => updateModelSettings(db, { fitMin: 1.5 }), /贴合兴趣达标线/);
    assert.throws(() => updateModelSettings(db, { screeningPrompt: "" }), /初筛提示词不能为空/);
    assert.throws(() => updateModelSettings(db, { unknownKey: 1 }), /Unrecognized key/i);
  } finally {
    db.close();
  }
});
