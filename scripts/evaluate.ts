import path from "node:path";
import { pathToFileURL } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/server/db.ts";
import {
  scoreItem,
  screenItem,
  type FetchLike,
  type JudgmentRecord,
  type ModelApiOptions,
  type ScreeningPurpose,
  type ScreeningRecord,
} from "../src/server/model.ts";
import {
  incrementHoldoutEvaluationCount,
  readModelSettings,
  type ModelSettings,
} from "../src/server/model-settings.ts";
import { computeItemScore } from "../src/server/model-verdict.ts";

/**
 * 评测脚本：开发集用来对比初筛模型和扫排序权重，留出集用来验收。
 * 两级判断、素材构造、排序分全部 import 线上同一份实现，不复制请求和提示词；
 * 身份去重也由 screenItem / scoreItem 负责，所以同一数据库重跑不会重复调用模型。
 */

export type EvaluationSplit = "development" | "holdout";

export interface EvaluationOptions {
  split: EvaluationSplit;
  dbPath: string;
  baseUrl?: string;
  /** 线上第一级模型；开发集对比的候选模型也以它为运行环境。 */
  screeningModel?: string;
  /** 线上第二级模型（默认 group/group）。 */
  scoringModel?: string;
  /** 开发集候选初筛模型；缺省回退到 screeningModel。 */
  candidateModels?: readonly string[];
  apiKey?: string;
  fetchImpl?: FetchLike;
  screeningConcurrency?: number;
  scoringConcurrency?: number;
  requestTimeoutMs?: number;
  /** 测试注入固定时钟，让排序分可复现；CLI 不传就是当前时间。 */
  nowMs?: number;
}

export interface EvaluationResult {
  exitCode: 0 | 1 | 2;
  lines: string[];
}

const DEVELOPMENT_MIN = 50;
// 留出集门槛从 100 降到 70（用户 2026-12-14 决定：标注到 73 条就开评，不凑满 100）。
const HOLDOUT_MIN = 70;
const HOLDOUT_EVALUATION_LIMIT = 3;
const TOP_N = 20;
const REQUIRED_DELTA = 6;
const SCORE_WEIGHTS = [0.5, 0.6, 0.7, 0.8, 0.9] as const;
const HALF_LIFE_DAYS = [3, 7, 14, 30, 60] as const;
const DEFAULT_BASE_URL = "http://127.0.0.1:3425";
// 用户故事 59：开发集和留出集的标注样本都要覆盖 B站、X、公众号三个信源。
const REQUIRED_SOURCES = [
  { source: "bilibili", label: "B站" },
  { source: "x", label: "X" },
  { source: "wechat", label: "公众号" },
] as const;

interface LabelSample {
  itemId: number;
  verdict: "up" | "down";
  source: string;
  publishedAt: string | null;
  firstSeenAt: string;
}

interface LabelRow {
  item_id: number;
  verdict: "up" | "down";
  source: string;
  published_at: string | null;
  first_seen_at: string;
}

interface ItemFailure {
  itemId: number;
  error: unknown;
}

interface ScreeningBatch {
  records: Map<number, ScreeningRecord>;
  failures: ItemFailure[];
}

interface ScoreBatch {
  judgments: Map<number, JudgmentRecord>;
  failures: ItemFailure[];
}

interface ScreeningComparison {
  ads: number;
  noTopic: number;
  passed: number;
  passedUp: number;
  passedDown: number;
  failed: number;
  failedUp: number;
  failedDown: number;
}

/* ------------------------------------------------------------------------- */
/* 标注样本与模型调用                                                        */
/* ------------------------------------------------------------------------- */

function readLabelSamples(db: DatabaseSync, split: EvaluationSplit): LabelSample[] {
  const rows = db
    .prepare(
      `SELECT i.id AS item_id, f.verdict, i.source, i.published_at, i.first_seen_at
       FROM label_assignments la
       JOIN feedback f ON f.id = la.feedback_id
       JOIN items i ON i.id = f.item_id
       WHERE la.split = ?
       ORDER BY i.id`,
    )
    .all(split) as unknown as LabelRow[];
  return rows.map((row) => ({
    itemId: row.item_id,
    verdict: row.verdict,
    source: row.source,
    publishedAt: row.published_at,
    firstSeenAt: row.first_seen_at,
  }));
}

/** 缺哪个信源就报哪个；manual 等其它来源不顶替三个必需信源。 */
function missingLabelSources(samples: readonly LabelSample[]): string[] {
  const present = new Set(samples.map((sample) => sample.source));
  return REQUIRED_SOURCES.filter(({ source }) => !present.has(source)).map(({ label }) => label);
}

function clampConcurrency(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(16, Math.max(1, Math.floor(value)));
}

/** 固定数量 worker 抢下标；错误由 worker 自己收进 failures，不中断其它条目。 */
async function runConcurrently<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      await worker(items[index]!);
    }
  });
  await Promise.all(workers);
}

async function ensureScreenings(
  db: DatabaseSync,
  samples: readonly LabelSample[],
  model: string,
  api: Omit<ModelApiOptions, "screeningModel">,
  concurrency: number,
  purpose: ScreeningPurpose,
): Promise<ScreeningBatch> {
  const records = new Map<number, ScreeningRecord>();
  const failures: ItemFailure[] = [];
  await runConcurrently(samples, concurrency, async (sample) => {
    try {
      records.set(
        sample.itemId,
        await screenItem(db, sample.itemId, { ...api, screeningModel: model, screeningPurpose: purpose }),
      );
    } catch (error) {
      failures.push({ itemId: sample.itemId, error });
    }
  });
  failures.sort((a, b) => a.itemId - b.itemId);
  return { records, failures };
}

function screeningPassed(screening: ScreeningRecord, settings: ModelSettings): boolean {
  return screening.isAd < settings.isAdMax && screening.topicId !== null;
}

async function ensureScores(
  db: DatabaseSync,
  samples: readonly LabelSample[],
  screenings: Map<number, ScreeningRecord>,
  settings: ModelSettings,
  api: ModelApiOptions,
  concurrency: number,
): Promise<ScoreBatch> {
  const judgments = new Map<number, JudgmentRecord>();
  const failures: ItemFailure[] = [];
  const targets = samples.filter((sample) => {
    const screening = screenings.get(sample.itemId);
    return screening !== undefined && screeningPassed(screening, settings);
  });
  await runConcurrently(targets, concurrency, async (sample) => {
    const screening = screenings.get(sample.itemId)!;
    try {
      const judgment = await scoreItem(
        db,
        sample.itemId,
        {
          contentHash: screening.contentHash,
          topicId: screening.topicId,
          isAd: screening.isAd,
        },
        api,
      );
      if (judgment === null) {
        failures.push({ itemId: sample.itemId, error: new Error("主题不存在，无法打分") });
      } else {
        judgments.set(sample.itemId, judgment);
      }
    } catch (error) {
      failures.push({ itemId: sample.itemId, error });
    }
  });
  failures.sort((a, b) => a.itemId - b.itemId);
  return { judgments, failures };
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, " ").slice(0, 200);
}

function firstErrorSuffix(failures: readonly ItemFailure[]): string {
  const first = failures[0];
  return first ? `首个错误：${errorMessage(first.error)}` : "";
}

/* ------------------------------------------------------------------------- */
/* 对比与排序                                                                */
/* ------------------------------------------------------------------------- */

function compareScreenings(
  samples: readonly LabelSample[],
  records: Map<number, ScreeningRecord>,
  settings: ModelSettings,
): ScreeningComparison {
  const comparison: ScreeningComparison = {
    ads: 0,
    noTopic: 0,
    passed: 0,
    passedUp: 0,
    passedDown: 0,
    failed: 0,
    failedUp: 0,
    failedDown: 0,
  };
  for (const sample of samples) {
    const screening = records.get(sample.itemId);
    if (!screening) continue;
    if (screening.isAd >= settings.isAdMax) comparison.ads += 1;
    if (screening.topicId === null) comparison.noTopic += 1;
    const passed = screeningPassed(screening, settings);
    if (passed) {
      comparison.passed += 1;
      if (sample.verdict === "up") comparison.passedUp += 1;
      else comparison.passedDown += 1;
    } else {
      comparison.failed += 1;
      if (sample.verdict === "up") comparison.failedUp += 1;
      else comparison.failedDown += 1;
    }
  }
  return comparison;
}

function screeningComparisonLine(
  model: string,
  comparison: ScreeningComparison,
  failureCount: number,
): string {
  const failureSuffix = failureCount ? `，调用失败 ${failureCount}` : "";
  return `初筛模型 ${model}：判为广告 ${comparison.ads}，无主题 ${comparison.noTopic}，初筛通过 ${comparison.passed}（👍 ${comparison.passedUp}/👎 ${comparison.passedDown}），未通过 ${comparison.failed}（👍 ${comparison.failedUp}/👎 ${comparison.failedDown}）${failureSuffix}。`;
}

/** 发布时间新的在前，未知时间最后，再按 id 倒序稳定。 */
function comparePublished(a: LabelSample, b: LabelSample): number {
  const aTime = a.publishedAt ? Date.parse(a.publishedAt) : Number.NaN;
  const bTime = b.publishedAt ? Date.parse(b.publishedAt) : Number.NaN;
  const aKnown = Number.isFinite(aTime);
  const bKnown = Number.isFinite(bTime);
  if (aKnown !== bKnown) return aKnown ? -1 : 1;
  if (aKnown && bKnown && aTime !== bTime) return bTime - aTime;
  return b.itemId - a.itemId;
}

function rankByScore(
  samples: readonly LabelSample[],
  judgments: Map<number, JudgmentRecord>,
  settings: Pick<ModelSettings, "scoreWeight" | "freshnessWeight" | "freshnessHalfLifeDays">,
  nowMs: number,
): LabelSample[] {
  return [...samples]
    .map((sample) => ({
      sample,
      score: computeItemScore(
        judgments.get(sample.itemId) ?? null,
        sample.publishedAt,
        sample.firstSeenAt,
        settings,
        nowMs,
      ),
    }))
    .sort((a, b) => b.score - a.score || comparePublished(a.sample, b.sample))
    .map((entry) => entry.sample);
}

function countTopUps(samples: readonly LabelSample[]): number {
  return samples.slice(0, TOP_N).filter((sample) => sample.verdict === "up").length;
}

function verdictCounts(samples: readonly LabelSample[]): { up: number; down: number } {
  const up = samples.filter((sample) => sample.verdict === "up").length;
  return { up, down: samples.length - up };
}

function formatWeight(value: number): string {
  return value.toFixed(1);
}

/* ------------------------------------------------------------------------- */
/* development                                                               */
/* ------------------------------------------------------------------------- */

async function evaluateDevelopment(
  db: DatabaseSync,
  samples: readonly LabelSample[],
  options: EvaluationOptions,
  screeningModel: string,
  scoringModel: string,
  candidateModels: readonly string[],
  api: ModelApiOptions,
  nowMs: number,
): Promise<EvaluationResult> {
  const settings = readModelSettings(db);
  const counts = verdictCounts(samples);
  const lines = [`开发集评测：标注样本 ${samples.length} 条（👍 ${counts.up} / 👎 ${counts.down}）。`];
  const screeningConcurrency = clampConcurrency(options.screeningConcurrency, 4);
  const scoringConcurrency = clampConcurrency(options.scoringConcurrency, 2);

  // 候选模型只影响初筛对比；第二级统一用线上模型，保证排序结果可比。
  for (const model of candidateModels) {
    const batch = await ensureScreenings(db, samples, model, api, screeningConcurrency, "candidate");
    lines.push(screeningComparisonLine(model, compareScreenings(samples, batch.records, settings), batch.failures.length));
  }

  const production = await ensureScreenings(db, samples, screeningModel, api, screeningConcurrency, "production");
  const scores = await ensureScores(db, samples, production.records, settings, api, scoringConcurrency);

  const missingScreenings = samples.filter((sample) => !production.records.has(sample.itemId)).length;
  const passedSamples = samples.filter((sample) => {
    const screening = production.records.get(sample.itemId);
    return screening !== undefined && screeningPassed(screening, settings);
  });
  const missingJudgments = passedSamples.filter((sample) => !scores.judgments.has(sample.itemId)).length;
  if (missingScreenings > 0 || missingJudgments > 0) {
    if (missingScreenings > 0) {
      lines.push(
        `无法评测：有 ${missingScreenings} 条标注条目缺少初筛结果（模型调用失败或输出不合规），未生成评测结果。${firstErrorSuffix(production.failures)}`,
      );
    }
    if (missingJudgments > 0) {
      lines.push(
        `无法评测：有 ${missingJudgments} 条初筛通过的标注条目缺少打分结果（模型调用失败或输出不合规），未生成评测结果。${firstErrorSuffix(scores.failures)}`,
      );
    }
    return { exitCode: 2, lines };
  }

  lines.push(
    `线上初筛模型 ${screeningModel}：初筛通过 ${passedSamples.length}；第二级 ${scoringModel} 完成打分 ${scores.judgments.size} 条。`,
  );

  lines.push(
    `当前设置（score_weight ${formatWeight(settings.scoreWeight)} / 半衰期 ${settings.freshnessHalfLifeDays} 天）：前 ${TOP_N} 条 👍 ${countTopUps(rankByScore(samples, scores.judgments, settings, nowMs))}。`,
  );

  const sweep: { weight: number; halfLife: number; ups: number }[] = [];
  for (const weight of SCORE_WEIGHTS) {
    for (const halfLife of HALF_LIFE_DAYS) {
      const variant = {
        ...settings,
        scoreWeight: weight,
        freshnessWeight: 1 - weight,
        freshnessHalfLifeDays: halfLife,
      };
      sweep.push({
        weight,
        halfLife,
        ups: countTopUps(rankByScore(samples, scores.judgments, variant, nowMs)),
      });
    }
  }
  // 稳定排序：同分时保留扫描顺序，输出不会因运行环境改变。
  const best = [...sweep].sort((a, b) => b.ups - a.ups).slice(0, 3);
  lines.push(`最好的组（前 ${best.length}）：`);
  for (const group of best) {
    lines.push(
      `  score_weight ${group.weight.toFixed(1)} / half_life_days ${group.halfLife}：前 ${TOP_N} 条 👍 ${group.ups}`,
    );
  }
  const timeTopUps = countTopUps([...samples].sort(comparePublished));
  lines.push(`按发布时间前 ${TOP_N} 条 👍 ${timeTopUps}。`);

  return { exitCode: 0, lines };
}

/* ------------------------------------------------------------------------- */
/* holdout                                                                   */
/* ------------------------------------------------------------------------- */

async function evaluateHoldout(
  db: DatabaseSync,
  samples: readonly LabelSample[],
  options: EvaluationOptions,
  screeningModel: string,
  api: ModelApiOptions,
  nowMs: number,
): Promise<EvaluationResult> {
  const settings = readModelSettings(db);
  const counts = verdictCounts(samples);
  const header = `留出集评测：标注样本 ${samples.length} 条（👍 ${counts.up} / 👎 ${counts.down}）；当前设置 score_weight ${formatWeight(settings.scoreWeight)} / 半衰期 ${settings.freshnessHalfLifeDays} 天。`;
  const lines = [header];

  const screenings = await ensureScreenings(
    db,
    samples,
    screeningModel,
    api,
    clampConcurrency(options.screeningConcurrency, 4),
    "production",
  );
  const scores = await ensureScores(
    db,
    samples,
    screenings.records,
    settings,
    api,
    clampConcurrency(options.scoringConcurrency, 2),
  );

  const missingScreenings = samples.filter((sample) => !screenings.records.has(sample.itemId)).length;
  const passedSamples = samples.filter((sample) => {
    const screening = screenings.records.get(sample.itemId);
    return screening !== undefined && screeningPassed(screening, settings);
  });
  const missingJudgments = passedSamples.filter((sample) => !scores.judgments.has(sample.itemId)).length;
  if (missingScreenings > 0 || missingJudgments > 0) {
    if (missingScreenings > 0) {
      lines.push(
        `无法评测：有 ${missingScreenings} 条标注条目缺少初筛结果（模型调用失败或输出不合规），未生成评测结果。${firstErrorSuffix(screenings.failures)}`,
      );
    }
    if (missingJudgments > 0) {
      lines.push(
        `无法评测：有 ${missingJudgments} 条初筛通过的标注条目缺少打分结果（模型调用失败或输出不合规），未生成评测结果。${firstErrorSuffix(scores.failures)}`,
      );
    }
    return { exitCode: 2, lines };
  }

  const scoreTopUps = countTopUps(rankByScore(samples, scores.judgments, settings, nowMs));
  const timeTopUps = countTopUps([...samples].sort(comparePublished));
  const delta = scoreTopUps - timeTopUps;
  const passed = delta >= REQUIRED_DELTA;
  lines.push(
    `留出集验收：排序分前 ${TOP_N} 条 👍 ${scoreTopUps}；发布时间前 ${TOP_N} 条 👍 ${timeTopUps}；差值 ${delta}，${passed ? "通过" : "未通过"}（${passed ? "≥6" : "<6"}）。`,
  );
  lines.push(
    `留出集已用于验收 ${readModelSettings(db).holdoutEvaluationCount} 次（上限 ${HOLDOUT_EVALUATION_LIMIT} 次）。`,
  );
  return { exitCode: passed ? 0 : 1, lines };
}

/* ------------------------------------------------------------------------- */
/* 入口                                                                      */
/* ------------------------------------------------------------------------- */

export async function runEvaluation(options: EvaluationOptions): Promise<EvaluationResult> {
  let db: DatabaseSync;
  try {
    db = openDatabase(options.dbPath);
  } catch (error) {
    return { exitCode: 2, lines: [`无法评测：打不开数据库 ${options.dbPath}：${errorMessage(error)}`] };
  }

  try {
    const development = readLabelSamples(db, "development");
    const holdout = readLabelSamples(db, "holdout");
    // 两种模式都要求开发集 ≥50 且留出集 ≥HOLDOUT_MIN（门槛值见文件顶部常量）。
    const enough = development.length >= DEVELOPMENT_MIN && holdout.length >= HOLDOUT_MIN;
    if (!enough) {
      const developmentMissing = Math.max(0, DEVELOPMENT_MIN - development.length);
      const holdoutMissing = Math.max(0, HOLDOUT_MIN - holdout.length);
      return {
        exitCode: 2,
        lines: [
          `拒绝运行：标注样本不足。开发集 ${development.length}/${DEVELOPMENT_MIN}，还差 ${developmentMissing} 条；留出集 ${holdout.length}/${HOLDOUT_MIN}，还差 ${holdoutMissing} 条。`,
        ],
      };
    }

    // 两种模式都在调用模型和增加留出集计数之前检查信源覆盖，避免白跑或浪费验收次数。
    const missingSources = missingLabelSources([...development, ...holdout]);
    if (missingSources.length) {
      return {
        exitCode: 2,
        lines: [
          `拒绝运行：标注样本缺少信源：${missingSources.join("、")}（B站、X、公众号各至少 1 条）。`,
        ],
      };
    }

    if (options.split === "holdout") {
      const count = readModelSettings(db).holdoutEvaluationCount;
      if (count >= HOLDOUT_EVALUATION_LIMIT) {
        return {
          exitCode: 2,
          lines: [`拒绝运行：这批留出集已经用于验收 ${count} 次，达到上限。`],
        };
      }
    }

    const screeningModel = options.screeningModel?.trim() ?? "";
    const scoringModel = options.scoringModel?.trim() ?? "";
    const missingModels: string[] = [];
    if (!screeningModel) missingModels.push("初筛模型（MODEL_SCREENING_NAME）");
    if (!scoringModel) missingModels.push("打分模型（MODEL_SCORING_NAME）");
    if (missingModels.length) {
      return {
        exitCode: 2,
        lines: [`无法评测：没有配置${missingModels.join("、")}，无法调用两级判断。`],
      };
    }

    const explicitCandidates = (options.candidateModels ?? [])
      .map((model) => model.trim())
      .filter((model) => model.length > 0);
    const candidateModels = explicitCandidates.length ? explicitCandidates : [screeningModel];
    const baseUrl = options.baseUrl?.trim() || DEFAULT_BASE_URL;
    const api: ModelApiOptions = {
      baseUrl,
      screeningModel,
      scoringModel,
      apiKey: options.apiKey,
      fetchImpl: options.fetchImpl,
      requestTimeoutMs: options.requestTimeoutMs,
    };
    const nowMs = options.nowMs ?? Date.now();
    const samples = options.split === "development" ? development : holdout;

    if (options.split === "holdout") {
      // 预检通过后先计数，模型调用失败也不再回退；development 不计。
      // 计数只能走这个入口，公开设置接口不接受该键。
      incrementHoldoutEvaluationCount(db);
      return await evaluateHoldout(db, samples, options, screeningModel, api, nowMs);
    }
    return await evaluateDevelopment(
      db,
      samples,
      options,
      screeningModel,
      scoringModel,
      candidateModels,
      api,
      nowMs,
    );
  } catch (error) {
    return { exitCode: 2, lines: [`无法评测：${errorMessage(error)}`] };
  } finally {
    db.close();
  }
}

/* ------------------------------------------------------------------------- */
/* CLI                                                                       */
/* ------------------------------------------------------------------------- */

const USAGE =
  "用法：npm run evaluate -- --split=development|holdout [--models=a,b] [--db=/path/to/glean.db]";

interface ParsedArguments {
  help: boolean;
  split?: string;
  models?: string[];
  dbPath?: string;
}

function parseArguments(argv: readonly string[]): ParsedArguments {
  const parsed: ParsedArguments = { help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (argument === "--help" || argument === "-h") {
      parsed.help = true;
      continue;
    }
    const equals = argument.indexOf("=");
    const name = equals === -1 ? argument : argument.slice(0, equals);
    const inlineValue = equals === -1 ? undefined : argument.slice(equals + 1);
    if (name === "--split") {
      parsed.split = inlineValue ?? argv[(index += 1)];
      if (!parsed.split) throw new Error("--split 需要一个值");
      continue;
    }
    if (name === "--models") {
      const value = inlineValue ?? argv[(index += 1)];
      if (value === undefined) throw new Error("--models 需要一个值");
      parsed.models = value
        .split(",")
        .map((model) => model.trim())
        .filter((model) => model.length > 0);
      continue;
    }
    if (name === "--db") {
      parsed.dbPath = inlineValue ?? argv[(index += 1)];
      if (!parsed.dbPath) throw new Error("--db 需要一个值");
      continue;
    }
    throw new Error(`未知参数：${argument}`);
  }
  return parsed;
}

function readConcurrencyEnv(name: string): number | undefined {
  const value = Number(process.env[name] ?? "");
  return Number.isInteger(value) && value >= 1 && value <= 16 ? value : undefined;
}

function readTimeoutEnv(): number | undefined {
  const value = Number(process.env.MODEL_REQUEST_TIMEOUT_MS ?? "");
  return Number.isInteger(value) && value >= 1_000 ? value : undefined;
}

function splitList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((model) => model.trim())
    .filter((model) => model.length > 0);
}

async function main(): Promise<void> {
  try {
    process.loadEnvFile(path.resolve(process.cwd(), ".env"));
  } catch {
    // .env 可选；容器和测试直接用环境变量。
  }
  const parsed = parseArguments(process.argv.slice(2));
  if (parsed.help) {
    console.log(USAGE);
    return;
  }
  if (parsed.split !== "development" && parsed.split !== "holdout") {
    throw new Error(`--split 只能是 development 或 holdout，收到：${parsed.split ?? "（空）"}`);
  }
  const dbPath = parsed.dbPath?.trim() || process.env.DATABASE_PATH?.trim() || "data/glean.db";
  const result = await runEvaluation({
    split: parsed.split,
    dbPath,
    baseUrl: process.env.MAGPIE_BASE_URL?.trim() || undefined,
    screeningModel: process.env.MODEL_SCREENING_NAME?.trim(),
    scoringModel: process.env.MODEL_SCORING_NAME?.trim(),
    candidateModels: parsed.models ?? splitList(process.env.MODEL_SCREENING_CANDIDATES),
    apiKey: process.env.MAGPIE_API_KEY?.trim() || undefined,
    screeningConcurrency: readConcurrencyEnv("MODEL_SCREENING_CONCURRENCY"),
    scoringConcurrency: readConcurrencyEnv("MODEL_SCORING_CONCURRENCY"),
    requestTimeoutMs: readTimeoutEnv(),
  });
  for (const line of result.lines) console.log(line);
  process.exitCode = result.exitCode;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(path.resolve(entry)).href) {
  try {
    await main();
  } catch (error) {
    console.error(`无法评测：${errorMessage(error)}`);
    console.error(USAGE);
    process.exitCode = 2;
  }
}
