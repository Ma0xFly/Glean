import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "./db.ts";

let database: DatabaseSync | undefined;

/**
 * 页面 loader/action 与后续模块共用的数据库连接。
 * 惰性打开：构建和类型检查时不碰文件系统；第一次请求时才按 DATABASE_PATH 打开。
 * 路径相对 process.cwd()，和 src/server/index.ts 的解释方式保持一致。
 */
export function getDatabase(): DatabaseSync {
  if (!database) {
    const filename = process.env.DATABASE_PATH?.trim() || "data/glean.db";
    database = openDatabase(path.resolve(process.cwd(), filename));
  }
  return database;
}
