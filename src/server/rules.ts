import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { badRequest, readJsonBody } from "./http.ts";
import { createScreeningEvaluator, readMaxAgeDays } from "./screening.ts";

/**
 * 屏蔽规则与例外规则。
 * 匹配只在标题、简介、作者名上做：关键词和正则看标题+简介，作者名只做精确匹配。
 * 例外优先：命中任意一条例外规则就不屏蔽，也不写命中记录。
 */

export type RuleKind = "block" | "exception";
export type MatchType = "keyword" | "regex" | "author";
export type RuleScope = "all" | "bilibili" | "x" | "wechat" | "manual";

export const RULE_PATTERN_MAX_LENGTH = 500;
const RULES_FINGERPRINT_KEY = "rules_fingerprint";

const MATCH_TYPES = ["keyword", "regex", "author"] as const;
const SCOPES = ["all", "bilibili", "x", "wechat", "manual"] as const;

export interface RuleRecord {
  id: number;
  matchType: MatchType;
  pattern: string;
  scope: RuleScope;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  /** 命中该规则的条目数；例外规则恒为 0。 */
  hitCount: number;
}

/** 业务错误：JSON 接口和页面 action 共用同一套状态码与提示。 */
export class RuleError extends Error {
  readonly status: 400 | 404 | 409;
  readonly code: "invalid_rule" | "rule_not_found" | "duplicate_rule";

  constructor(status: 400 | 404 | 409, code: RuleError["code"], message: string) {
    super(message);
    this.name = "RuleError";
    this.status = status;
    this.code = code;
  }
}

const ruleKindSchema = z.enum(["block", "exception"], { error: "规则类型只能是 block 或 exception" });
const matchTypeSchema = z.enum(MATCH_TYPES, { error: "匹配方式只能是 keyword、regex 或 author" });
const scopeSchema = z.enum(SCOPES, { error: "生效范围只能是 all、bilibili、x、wechat 或 manual" });
const patternSchema = z
  .string({ error: "匹配内容必须是文本" })
  .trim()
  .min(1, "匹配内容不能为空")
  .max(RULE_PATTERN_MAX_LENGTH, `匹配内容最长 ${RULE_PATTERN_MAX_LENGTH} 个字符`);
const enabledSchema = z.boolean({ error: "enabled 必须是布尔值" });

const createSchema = z.object({
  kind: ruleKindSchema,
  matchType: matchTypeSchema,
  pattern: patternSchema,
  scope: scopeSchema.default("all"),
  enabled: enabledSchema.default(true),
});

const updateSchema = z
  .object({
    matchType: matchTypeSchema.optional(),
    pattern: patternSchema.optional(),
    scope: scopeSchema.optional(),
    enabled: enabledSchema.optional(),
  })
  .refine(
    (value) => value.matchType !== undefined || value.pattern !== undefined || value.scope !== undefined || value.enabled !== undefined,
    { message: "没有要更新的字段" },
  );

function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new RuleError(400, "invalid_rule", parsed.error.issues[0]?.message ?? "规则不合法");
  }
  return parsed.data;
}

function ruleTable(kind: string): "block_rules" | "exception_rules" {
  if (kind === "block") return "block_rules";
  if (kind === "exception") return "exception_rules";
  throw new RuleError(404, "rule_not_found", "未知的规则类型");
}

function parseIdOrThrow(value: unknown): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new RuleError(400, "invalid_rule", "规则 id 必须是正整数");
  return id;
}

/**
 * 拒绝容易指数级回溯的形状，一条规则就能拖慢整次重判：
 * - 分组内部已有 *、+ 或 {n,}，分组本身又被无上界量词修饰，如 (a+)+、(.*)*；
 * - 分组内含 |（或嵌套子分组含 |），又被无上界量词修饰，如 (a|aa)+。
 * 只有明确上界的 {n,m}（含 {n}）不算无上界，因此 (ab){2} 这类写法保留。
 */
function hasNestedQuantifier(pattern: string): boolean {
  // 每层分组一个状态：层内是否出现过无上界量词、是否出现过 |；第 0 层是整条正则。
  const groups: { unbounded: boolean; alternation: boolean }[] = [{ unbounded: false, alternation: false }];
  let escaped = false;
  let inClass = false;

  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (inClass) {
      if (char === "]") inClass = false;
      continue;
    }
    if (char === "[") {
      inClass = true;
      continue;
    }
    if (char === "(") {
      groups.push({ unbounded: false, alternation: false });
      continue;
    }
    if (char === ")") {
      const inner = groups.pop();
      // 不成对的 ) 由 RegExp 编译报错，这里只负责复杂度判断。
      if (!inner) continue;
      const next = pattern[index + 1];
      const quantified = next === "*" || next === "+" || (next === "{" && isUnboundedBrace(pattern, index + 1));
      if (quantified && (inner.unbounded || inner.alternation)) return true;
      const parent = groups[groups.length - 1]!;
      // 分组内容会进入父层：把危险形状向上传播，((a+))+、((a|aa))+ 也能拦住。
      if (inner.unbounded) parent.unbounded = true;
      if (inner.alternation) parent.alternation = true;
      if (quantified) parent.unbounded = true;
      continue;
    }
    if (char === "|") {
      groups[groups.length - 1]!.alternation = true;
      continue;
    }
    if (char === "*" || char === "+") {
      groups[groups.length - 1]!.unbounded = true;
      continue;
    }
    if (char === "{" && isUnboundedBrace(pattern, index)) {
      groups[groups.length - 1]!.unbounded = true;
    }
  }
  return false;
}

/** 判断 index 处的 {n,} 是否没有上界；{n} 与 {n,m} 都是有界的。 */
function isUnboundedBrace(pattern: string, index: number): boolean {
  const match = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(index));
  if (!match) return false;
  return match[2] !== undefined && match[2] === "";
}

function validatePattern(matchType: MatchType, pattern: string): void {
  if (matchType !== "regex") return;
  try {
    // 统一用 i 编译：匹配不区分大小写，和关键词、作者名保持一致。
    new RegExp(pattern, "i");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new RuleError(400, "invalid_rule", `正则表达式无效：${detail}`);
  }
  if (hasNestedQuantifier(pattern)) {
    throw new RuleError(
      400,
      "invalid_rule",
      "正则表达式太复杂：不允许在已有量词的分组里再嵌套量词（如 (a+)+、(.*)*），也不允许用无上界量词重复含 | 的分组（如 (a|aa)+），以免拖慢重判",
    );
  }
}

interface RuleRow {
  id: number;
  match_type: MatchType;
  pattern: string;
  scope: RuleScope;
  enabled: number;
  created_at: string;
  updated_at: string;
  hit_count: number;
}

function toRuleRecord(row: RuleRow): RuleRecord {
  return {
    id: row.id,
    matchType: row.match_type,
    pattern: row.pattern,
    scope: row.scope,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    hitCount: row.hit_count,
  };
}

const RULE_COLUMNS = `r.id, r.match_type, r.pattern, r.scope, r.enabled, r.created_at, r.updated_at`;

function readRuleRows(db: DatabaseSync, kind: RuleKind): RuleRecord[] {
  const table = ruleTable(kind);
  // 例外规则没有命中记录；只有屏蔽规则的命中数要从 block_hits 数出来。
  const hitCount = kind === "block" ? "(SELECT COUNT(*) FROM block_hits h WHERE h.block_rule_id = r.id)" : "0";
  const rows = db
    .prepare(`SELECT ${RULE_COLUMNS}, ${hitCount} AS hit_count FROM ${table} r ORDER BY r.id`)
    .all() as unknown as RuleRow[];
  return rows.map(toRuleRecord);
}

function readRule(db: DatabaseSync, kind: RuleKind, id: number): RuleRecord | null {
  const table = ruleTable(kind);
  const hitCount = kind === "block" ? "(SELECT COUNT(*) FROM block_hits h WHERE h.block_rule_id = r.id)" : "0";
  const row = db
    .prepare(`SELECT ${RULE_COLUMNS}, ${hitCount} AS hit_count FROM ${table} r WHERE r.id = ?`)
    .get(id) as unknown as RuleRow | undefined;
  return row ? toRuleRecord(row) : null;
}

export function readRules(db: DatabaseSync): { block: RuleRecord[]; exception: RuleRecord[] } {
  return { block: readRuleRows(db, "block"), exception: readRuleRows(db, "exception") };
}

/**
 * 规则内容相同视为重复；因为匹配不区分大小写，关键词和作者名连大小写一起比。
 * 正则不能只靠 lower() 判断（\S 和 \s 语义不同），按原样比较。
 */
function assertNoDuplicate(
  db: DatabaseSync,
  kind: RuleKind,
  matchType: MatchType,
  pattern: string,
  scope: RuleScope,
  excludeId?: number,
): void {
  const table = ruleTable(kind);
  const comparison = matchType === "regex" ? "pattern = ?" : "lower(pattern) = lower(?)";
  const existing = db
    .prepare(`SELECT id FROM ${table} WHERE match_type = ? AND scope = ? AND ${comparison} AND id != ?`)
    .get(matchType, scope, pattern, excludeId ?? -1) as { id: number } | undefined;
  if (existing) {
    throw new RuleError(409, "duplicate_rule", "已经有一条相同的规则（匹配方式、内容、生效范围都一样）");
  }
}

function runInTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/* ------------------------------------------------------------------------- */
/* 判定与重判                                                                */
/* ------------------------------------------------------------------------- */

interface CompiledRule {
  id: number;
  matchType: MatchType;
  scope: RuleScope;
  /** 关键词和作者名预先转成小写；正则按 i 编译，不需要。 */
  needle: string | null;
  regex: RegExp | null;
}

interface Matcher {
  block: CompiledRule[];
  exception: CompiledRule[];
}

interface EvaluationItem {
  id: number;
  source: string;
  title: string;
  summary: string | null;
  author: string | null;
  rejection_reason: string | null;
}

export interface ItemEvaluation {
  blocked: boolean;
  /** 屏蔽状态是否发生变化；仅命中规则集合变化不算。 */
  changed: boolean;
  hitRuleIds: number[];
}

export type ItemEvaluator = (itemId: number) => ItemEvaluation | null;

function loadMatcher(db: DatabaseSync): Matcher {
  const load = (kind: RuleKind): CompiledRule[] => {
    const table = ruleTable(kind);
    const rows = db
      .prepare(`SELECT id, match_type, pattern, scope FROM ${table} WHERE enabled = 1 ORDER BY id`)
      .all() as unknown as { id: number; match_type: MatchType; pattern: string; scope: RuleScope }[];
    return rows.map((row) => ({
      id: row.id,
      matchType: row.match_type,
      scope: row.scope,
      needle: row.match_type === "regex" ? null : row.pattern.toLowerCase(),
      regex: row.match_type === "regex" ? new RegExp(row.pattern, "i") : null,
    }));
  };
  return { block: load("block"), exception: load("exception") };
}

function ruleMatches(rule: CompiledRule, item: EvaluationItem, haystack: string): boolean {
  if (rule.scope !== "all" && rule.scope !== item.source) return false;
  if (rule.matchType === "author") {
    return item.author !== null && item.author.trim().toLowerCase() === rule.needle;
  }
  if (rule.matchType === "keyword") {
    return haystack.includes(rule.needle!);
  }
  // 正则分别测标题和简介，不拼在一起，避免跨字段边界造成意外命中。
  return rule.regex!.test(item.title) || (item.summary !== null && rule.regex!.test(item.summary));
}

function createEvaluator(db: DatabaseSync, matcher: Matcher): ItemEvaluator {
  const findItem = db.prepare(
    "SELECT id, source, title, summary, author, rejection_reason FROM items WHERE id = ?",
  );
  const findFeedback = db.prepare("SELECT verdict FROM feedback WHERE item_id = ?");
  const clearHits = db.prepare("DELETE FROM block_hits WHERE item_id = ?");
  const insertHit = db.prepare("INSERT OR IGNORE INTO block_hits (item_id, block_rule_id) VALUES (?, ?)");
  const setReason = db.prepare("UPDATE items SET rejection_reason = ? WHERE id = ?");

  return (itemId: number): ItemEvaluation | null => {
    const item = findItem.get(itemId) as EvaluationItem | undefined;
    if (!item) return null;

    // 标题和简介只拼一次、只转一次小写，规则多时省掉重复分配。
    const haystack = `${item.title}\n${item.summary ?? ""}`.toLowerCase();
    const excepted = matcher.exception.some((rule) => ruleMatches(rule, item, haystack));
    const matched = excepted ? [] : matcher.block.filter((rule) => ruleMatches(rule, item, haystack));
    const blocked = matched.length > 0;
    const wasBlocked = item.rejection_reason === "blocked";

    if (blocked) {
      // 命中集合可能因为规则改动而变化，先清空再写当前命中的规则。
      clearHits.run(itemId);
      for (const rule of matched) insertHit.run(itemId, rule.id);
      // 屏蔽优先于其它已经写下的原因：之前是 disliked/out_of_range 也改成 blocked。
      if (!wasBlocked) setReason.run("blocked", itemId);
      return { blocked, changed: !wasBlocked, hitRuleIds: matched.map((rule) => rule.id) };
    }

    clearHits.run(itemId);
    // 只有之前确实被屏蔽才动原因；out_of_range、below_threshold 等其它阶段的原因不动。
    if (!wasBlocked) return { blocked, changed: false, hitRuleIds: [] };

    const feedback = findFeedback.get(itemId) as { verdict: string } | undefined;
    setReason.run(feedback?.verdict === "down" ? "disliked" : null, itemId);
    return { blocked, changed: true, hitRuleIds: [] };
  };
}

/** 给单条条目做判定；入库和按需校验用。 */
export function evaluateItemBlocking(db: DatabaseSync, itemId: number): boolean {
  const evaluation = createEvaluator(db, loadMatcher(db))(itemId);
  return evaluation?.blocked ?? false;
}

/** 入库时一次构造，整批复用同一条规则快照，避免每条条目都重新编译正则。 */
export function createItemEvaluator(db: DatabaseSync): ItemEvaluator {
  return createEvaluator(db, loadMatcher(db));
}

function rulesFingerprint(db: DatabaseSync): string {
  const parts: string[] = [];
  for (const kind of ["block", "exception"] as const) {
    const table = ruleTable(kind);
    const rows = db
      .prepare(`SELECT match_type, pattern, scope, enabled FROM ${table} ORDER BY match_type, pattern, scope, enabled`)
      .all() as unknown as { match_type: string; pattern: string; scope: string; enabled: number }[];
    for (const row of rows) parts.push(`${kind}|${row.match_type}|${row.pattern}|${row.scope}|${row.enabled}`);
  }
  // 把时效门槛也纳入指纹：新版本上线后旧指纹必然不一致，首次启动会重判一次存量条目。
  parts.push(`max_age_days|${readMaxAgeDays(db)}`);
  return createHash("sha256").update(parts.join("\n"), "utf8").digest("hex");
}

function writeFingerprint(db: DatabaseSync): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(RULES_FINGERPRINT_KEY, rulesFingerprint(db));
}

function recomputeAllInTransaction(db: DatabaseSync): { affected: number; blocked: number } {
  const evaluate = createEvaluator(db, loadMatcher(db));
  // 数字筛选和屏蔽规则共用这一遍全库扫描：先定屏蔽，再按最终状态定互动量。
  const evaluateScreening = createScreeningEvaluator(db);
  const ids = db.prepare("SELECT id FROM items ORDER BY id").all() as unknown as { id: number }[];
  let affected = 0;
  let blocked = 0;
  for (const { id } of ids) {
    const evaluation = evaluate(id);
    if (!evaluation) continue;
    const blockingChanged = evaluation.changed;
    if (evaluation.blocked) blocked += 1;
    // 屏蔽刚被解除时原因可能已置空，紧接着的数字筛选能把 out_of_range 补回来；
    // 屏蔽仍生效时 screening 只在原因为空时写入，不会覆盖 blocked。
    const screening = evaluateScreening(id);
    // affected 统计状态变化过的条目数，不是变化次数：两条轴都变也只算一次。
    if (blockingChanged || screening?.changed) affected += 1;
  }
  writeFingerprint(db);
  return { affected, blocked };
}

/** 对全库条目重判一次；同步完成，affected 统计屏蔽或数字筛选状态发生变化的条目数。 */
export function recomputeAllItems(db: DatabaseSync): { affected: number; blocked: number } {
  return runInTransaction(db, () => recomputeAllInTransaction(db));
}

/**
 * 服务启动时调用：规则指纹和 settings 里保存的不一样，说明停机期间规则被改过（或第一次启动），
 * 全库重判一次并把指纹写回。重判本身幂等，重复执行不会改变结果。
 */
export function ensureRulesConsistent(db: DatabaseSync): void {
  const stored = db.prepare("SELECT value FROM settings WHERE key = ?").get(RULES_FINGERPRINT_KEY) as
    | { value: string }
    | undefined;
  if (stored?.value === rulesFingerprint(db)) return;
  recomputeAllItems(db);
}

/* ------------------------------------------------------------------------- */
/* 规则增删改                                                                */
/* ------------------------------------------------------------------------- */

export function createRule(db: DatabaseSync, rawInput: unknown): { rule: RuleRecord; affected: number } {
  const input = parseOrThrow(createSchema, rawInput);
  validatePattern(input.matchType, input.pattern);
  assertNoDuplicate(db, input.kind, input.matchType, input.pattern, input.scope);

  const table = ruleTable(input.kind);
  try {
    return runInTransaction(db, () => {
      const result = db
        .prepare(`INSERT INTO ${table} (match_type, pattern, scope, enabled) VALUES (?, ?, ?, ?)`)
        .run(input.matchType, input.pattern, input.scope, input.enabled ? 1 : 0);
      const id = Number(result.lastInsertRowid);
      const { affected } = recomputeAllInTransaction(db);
      return { rule: readRule(db, input.kind, id)!, affected };
    });
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new RuleError(409, "duplicate_rule", "已经有一条相同的规则（匹配方式、内容、生效范围都一样）");
    }
    throw error;
  }
}

export function updateRule(
  db: DatabaseSync,
  kind: string,
  rawId: unknown,
  rawInput: unknown,
): { rule: RuleRecord; affected: number } {
  const ruleKind = parseOrThrow(ruleKindSchema, kind);
  const id = parseIdOrThrow(rawId);
  const input = parseOrThrow(updateSchema, rawInput);
  const table = ruleTable(ruleKind);

  try {
    return runInTransaction(db, () => {
      const existing = readRule(db, ruleKind, id);
      if (!existing) throw new RuleError(404, "rule_not_found", "规则不存在");

      const matchType = input.matchType ?? existing.matchType;
      const pattern = input.pattern ?? existing.pattern;
      const scope = input.scope ?? existing.scope;
      const enabled = input.enabled ?? existing.enabled;
      if (matchType !== existing.matchType || pattern !== existing.pattern) validatePattern(matchType, pattern);
      assertNoDuplicate(db, ruleKind, matchType, pattern, scope, id);

      db.prepare(
        `UPDATE ${table}
         SET match_type = ?, pattern = ?, scope = ?, enabled = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      ).run(matchType, pattern, scope, enabled ? 1 : 0, id);
      const { affected } = recomputeAllInTransaction(db);
      return { rule: readRule(db, ruleKind, id)!, affected };
    });
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new RuleError(409, "duplicate_rule", "已经有一条相同的规则（匹配方式、内容、生效范围都一样）");
    }
    throw error;
  }
}

export function deleteRule(db: DatabaseSync, kind: string, rawId: unknown): { affected: number } {
  const ruleKind = parseOrThrow(ruleKindSchema, kind);
  const id = parseIdOrThrow(rawId);
  const table = ruleTable(ruleKind);
  return runInTransaction(db, () => {
    const result = db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    if (result.changes === 0) throw new RuleError(404, "rule_not_found", "规则不存在");
    const { affected } = recomputeAllInTransaction(db);
    return { affected };
  });
}

/* ------------------------------------------------------------------------- */
/* HTTP 接口                                                                 */
/* ------------------------------------------------------------------------- */

function handleRuleError(c: Context, error: unknown): Response {
  if (error instanceof RuleError) return c.json({ error: error.code, message: error.message }, error.status);
  throw error;
}

/** 后台页面和测试共用的规则接口；不做登录，和配置接口一样只绑本机。 */
export function registerRuleRoutes(app: Hono, db: DatabaseSync): void {
  app.get("/api/admin/rules", (c) => c.json(readRules(db)));

  app.post("/api/admin/rules", async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return badRequest(c, "请求体必须是 JSON");
    try {
      return c.json(createRule(db, body.value), 201);
    } catch (error) {
      return handleRuleError(c, error);
    }
  });

  app.patch("/api/admin/rules/:kind/:id", async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return badRequest(c, "请求体必须是 JSON");
    try {
      return c.json(updateRule(db, c.req.param("kind"), c.req.param("id"), body.value));
    } catch (error) {
      return handleRuleError(c, error);
    }
  });

  app.delete("/api/admin/rules/:kind/:id", (c) => {
    try {
      return c.json(deleteRule(db, c.req.param("kind"), c.req.param("id")));
    } catch (error) {
      return handleRuleError(c, error);
    }
  });
}
