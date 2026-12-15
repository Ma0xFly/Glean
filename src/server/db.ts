import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * 迁移只追加、不修改历史条目：已发布的库按 PRAGMA user_version 逐段升级。
 * 表结构一次定好（见 ticket 01），后续模块只改代码。
 */
const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE topics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    interest_profile TEXT NOT NULL DEFAULT '',
    interest_profile_version INTEGER NOT NULL DEFAULT 0 CHECK (interest_profile_version >= 0),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;

  CREATE TABLE tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (topic_id, name)
  ) STRICT;
  CREATE INDEX tags_topic_id_idx ON tags (topic_id);

  -- 采集条件只对相关信源有意义，用可空列表达，不塞进 JSON，后台表单和脚本都直接读列。
  CREATE TABLE keywords (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (source IN ('bilibili', 'x')),
    search_term TEXT NOT NULL,
    bilibili_order TEXT CHECK (bilibili_order IS NULL OR bilibili_order IN ('favorite', 'comment', 'like', 'latest')),
    window_days INTEGER CHECK (window_days IS NULL OR window_days > 0),
    fetch_limit INTEGER CHECK (fetch_limit IS NULL OR fetch_limit > 0),
    x_min_likes INTEGER CHECK (x_min_likes IS NULL OR x_min_likes >= 0),
    x_since_date TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (tag_id, source, search_term)
  ) STRICT;
  CREATE INDEX keywords_tag_id_idx ON keywords (tag_id);

  -- 一个标签在一个信源上只有一组上下限；下限为空表示不设下限。
  CREATE TABLE engagement_limits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (source IN ('bilibili', 'x', 'wechat', 'manual')),
    min_value INTEGER CHECK (min_value IS NULL OR min_value >= 0),
    max_value INTEGER CHECK (max_value IS NULL OR max_value >= 0),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (tag_id, source),
    CHECK (min_value IS NULL OR max_value IS NULL OR min_value <= max_value)
  ) STRICT;

  CREATE TABLE wechat_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    account_name TEXT NOT NULL,
    account_id TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (topic_id, account_name)
  ) STRICT;
  CREATE INDEX wechat_subscriptions_topic_id_idx ON wechat_subscriptions (topic_id);

  -- url_normalized 是全库去重键；互动数据单独存 JSON，避免按信源拆列。
  -- model_status: pending=等待模型判断，processing=正在判断，done=已完成。
  -- rejection_reason: blocked=被屏蔽，out_of_range=超出范围，disliked=点过 👎，below_threshold=未达标。
  CREATE TABLE items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL CHECK (source IN ('bilibili', 'x', 'wechat', 'manual')),
    collection_method TEXT NOT NULL CHECK (collection_method IN ('keyword', 'account', 'manual')),
    search_term TEXT,
    collection_conditions TEXT,
    url TEXT NOT NULL,
    url_normalized TEXT NOT NULL UNIQUE,
    external_id TEXT,
    title TEXT NOT NULL,
    author TEXT,
    published_at TEXT,
    summary TEXT,
    content TEXT,
    transcript TEXT,
    engagement TEXT,
    content_hash TEXT NOT NULL,
    model_status TEXT NOT NULL DEFAULT 'pending' CHECK (model_status IN ('pending', 'processing', 'done')),
    rejection_reason TEXT CHECK (rejection_reason IS NULL OR rejection_reason IN ('blocked', 'out_of_range', 'disliked', 'below_threshold')),
    first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (source, external_id)
  ) STRICT;
  CREATE INDEX items_source_idx ON items (source);
  CREATE INDEX items_published_at_idx ON items (published_at);
  CREATE INDEX items_model_status_idx ON items (model_status);
  CREATE INDEX items_rejection_reason_idx ON items (rejection_reason);
  CREATE INDEX items_content_hash_idx ON items (content_hash);

  -- keyword_id 记录这条条目是经哪个关键词找到的；同一条目可属于多个标签。
  CREATE TABLE item_tags (
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    keyword_id INTEGER REFERENCES keywords(id) ON DELETE SET NULL,
    PRIMARY KEY (item_id, tag_id)
  ) STRICT;
  CREATE INDEX item_tags_tag_id_idx ON item_tags (tag_id);
  CREATE INDEX item_tags_keyword_id_idx ON item_tags (keyword_id);

  -- scope 存 'all' 或信源名；作者名只做精确匹配，正则长度由代码限制。
  CREATE TABLE block_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    match_type TEXT NOT NULL CHECK (match_type IN ('keyword', 'regex', 'author')),
    pattern TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'bilibili', 'x', 'wechat', 'manual')),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (match_type, pattern, scope)
  ) STRICT;

  CREATE TABLE exception_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    match_type TEXT NOT NULL CHECK (match_type IN ('keyword', 'regex', 'author')),
    pattern TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'bilibili', 'x', 'wechat', 'manual')),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (match_type, pattern, scope)
  ) STRICT;

  -- 一条条目可命中多条屏蔽规则，每条命中一行；规则删除时命中记录一并消失。
  CREATE TABLE block_hits (
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    block_rule_id INTEGER NOT NULL REFERENCES block_rules(id) ON DELETE CASCADE,
    matched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (item_id, block_rule_id)
  ) STRICT;
  CREATE INDEX block_hits_block_rule_id_idx ON block_hits (block_rule_id);

  -- 单用户，一条条目只有一条反馈；改主意时更新这一行，标注集划分因此保持稳定。
  CREATE TABLE feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL UNIQUE REFERENCES items(id) ON DELETE CASCADE,
    verdict TEXT NOT NULL CHECK (verdict IN ('up', 'down')),
    reason TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;

  -- 一条条目在每个主题各判一次；身份由内容哈希、主题、提示词版本、兴趣画像版本和模型共同确定。
  CREATE TABLE model_judgments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    content_hash TEXT NOT NULL,
    interest_fit INTEGER NOT NULL CHECK (interest_fit BETWEEN 0 AND 3),
    actionability INTEGER NOT NULL CHECK (actionability BETWEEN 0 AND 3),
    is_ad INTEGER NOT NULL CHECK (is_ad IN (0, 1)),
    reason TEXT NOT NULL,
    highlights TEXT,
    prompt_version INTEGER NOT NULL,
    interest_profile_version INTEGER NOT NULL,
    model TEXT NOT NULL,
    judged_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (item_id, topic_id, content_hash, prompt_version, interest_profile_version, model)
  ) STRICT;

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;

  CREATE TABLE collection_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL CHECK (source IN ('bilibili', 'x', 'wechat', 'manual')),
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed')),
    received_count INTEGER NOT NULL DEFAULT 0 CHECK (received_count >= 0),
    inserted_count INTEGER NOT NULL DEFAULT 0 CHECK (inserted_count >= 0),
    error TEXT
  ) STRICT;
  CREATE INDEX collection_runs_source_started_at_idx ON collection_runs (source, started_at DESC);

  -- 每条带反馈的样本只归一个集合，归入后不再改变；留出集的验收次数记在 settings 的
  -- holdout_evaluation_count 键里，避免为单个计数器另建表。
  CREATE TABLE label_assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    feedback_id INTEGER NOT NULL UNIQUE REFERENCES feedback(id) ON DELETE CASCADE,
    split TEXT NOT NULL CHECK (split IN ('development', 'holdout')),
    assigned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;
  `,
  // 第 2 段：第一级初筛单独一张表（model_judgments 保持 0A 定下的结构不动）。
  // 身份由内容哈希、初筛提示词版本、全部主题画像指纹和模型共同确定，所以版本变化会另起一行。
  // topic_probabilities 原样存模型返回的 JSON，读取层按当前达标线判断是否落选，不回写条目。
  `
  CREATE TABLE model_screenings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    content_hash TEXT NOT NULL,
    is_ad REAL NOT NULL CHECK (is_ad BETWEEN 0 AND 1),
    has_actionable_steps REAL NOT NULL CHECK (has_actionable_steps BETWEEN 0 AND 1),
    topic_id INTEGER REFERENCES topics(id) ON DELETE CASCADE, -- NULL = 都不属于
    topic_probabilities TEXT NOT NULL,                        -- JSON: {"topic:1":0.9,"none":0.1}
    topic_confidence REAL NOT NULL CHECK (topic_confidence BETWEEN 0 AND 1),
    prompt_version INTEGER NOT NULL,
    interest_profiles_version TEXT NOT NULL,                  -- 全部主题画像版本的稳定指纹
    model TEXT NOT NULL,
    judged_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (item_id, content_hash, prompt_version, interest_profiles_version, model)
  ) STRICT;

  -- 每级失败都按身份累计：内容、提示词或模型变化后是新身份，重新从 0 次算起。
  -- 到了次数上限就留在表里，runner 不再选中，便于排查最近一次失败原因。
  CREATE TABLE model_call_failures (
    stage TEXT NOT NULL CHECK (stage IN ('screening','scoring')),
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    identity TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error TEXT,
    next_attempt_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (item_id, stage, identity)
  ) STRICT;
  `,
  // 第 3 段：区分线上初筛和评测候选模型的初筛。候选结果只用于对比，
  // 不推进条目状态、不写落选原因，读层也不把它当成当前判断。
  // 身份唯一约束保持不变：候选模型与线上模型完全相同的时候复用同一行。
  `
  ALTER TABLE model_screenings ADD COLUMN purpose TEXT NOT NULL DEFAULT 'production'
    CHECK (purpose IN ('production', 'candidate'));
  CREATE INDEX model_screenings_purpose_idx ON model_screenings (purpose);
  `,
  // 第 4 段：展示用的 AI 推荐理由。与 model_screenings 同风格，按内容哈希另存一行：
  // 条目内容更新后旧理由不再匹配，runner 会为新内容另生成一条，不改 items 表结构。
  // 这张表只服务展示，不参与 model_status、筛选、排序和落选判定。
  `
  CREATE TABLE item_recommendations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    content_hash TEXT NOT NULL,
    recommendation TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt_version INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (item_id, content_hash, prompt_version, model)
  ) STRICT;
  `,
  // 第 5 段：标签和关键词可以停用。「不关注了」不能用删除表达：item_tags 的外键是级联删除，
  // 删标签会抹掉历史条目上的归属；停用只影响采集侧配置，历史数据和标签本身都保留。
  // 现有数据默认启用，避免升级后采集突然停下。
  `
  ALTER TABLE tags ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1));
  ALTER TABLE keywords ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1));
  `,
  // 第 6 段：收藏 / 稍后读。单独一张表，不混进 feedback：
  // 反馈参与标注集划分和落选判定，收藏不参与任何筛选，条目被淘汰或被反馈都不影响收藏标记。
  `
  CREATE TABLE bookmarks (
    item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;
  `,
  // 第 7 段：已读标记。单独一张表，不写进 items：只服务卡片展示，
  // 不参与反馈的落选判定和列表筛选；item_id 做主键天然去重，重复标已读不更新首次时间。
  `
  CREATE TABLE item_reads (
    item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    read_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;
  `,
];

export function openDatabase(filename: string): DatabaseSync {
  if (filename !== ":memory:") mkdirSync(path.dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  // WAL 必须在建表之前设置，且不能放进迁移事务；外键与忙等待跟着连接走。
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  migrate(db);
  return db;
}

function migrate(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
  const currentVersion = Number(row?.user_version ?? 0);
  for (let version = currentVersion; version < MIGRATIONS.length; version += 1) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(MIGRATIONS[version]!);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}
