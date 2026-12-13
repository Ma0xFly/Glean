import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { getRequestListener } from "@hono/node-server";
import { createApp } from "../src/server/app.ts";
import { openDatabase } from "../src/server/db.ts";
import { createModelRunner, type ModelRunner, type ModelRunnerOptions } from "../src/server/model.ts";
import { createServerHandler, type WebHandler } from "../src/server/request.ts";

export interface TestServer {
  baseUrl: string;
  dbPath: string;
  /** 传了 model 才存在；测试可以直接 tick，不必等定时器。 */
  modelRunner?: ModelRunner;
  close(): Promise<void>;
}

export interface StartTestServerOptions {
  ingestToken?: string;
  web?: WebHandler;
  /** 模型网关、模型名和并发；不传就不启动 runner。 */
  model?: Omit<ModelRunnerOptions, "db">;
  /** 用已有数据库启动（评测测试先造样本再经接口读设置）；不传就新建临时库。 */
  dbPath?: string;
}

/** 每个测试文件拿自己的临时数据库和临时端口，互不影响。 */
export async function startTestServer(options: StartTestServerOptions = {}): Promise<TestServer> {
  // 调用方给了已有库时不要删它：目录和生命周期由调用方负责。
  const directory = options.dbPath ? null : mkdtempSync(path.join(tmpdir(), "glean-test-"));
  const dbPath = options.dbPath ?? path.join(directory!, "glean.db");
  const db = openDatabase(dbPath);
  const app = createApp({ db, ingestToken: options.ingestToken });
  const web = options.web ?? (async () => new Response("not found", { status: 404 }));
  const modelRunner = options.model ? createModelRunner({ db, ...options.model }) : undefined;
  modelRunner?.start();
  const server = createServer(getRequestListener(createServerHandler(app, web)));
  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    dbPath,
    modelRunner,
    async close() {
      // 先停 runner，避免它在等服务器关闭时还往数据库里写。
      await modelRunner?.stop();
      const closed = Promise.withResolvers<void>();
      server.close((error) => (error ? closed.reject(error) : closed.resolve()));
      await closed.promise;
      db.close();
      if (directory !== null) rmSync(directory, { recursive: true, force: true });
    },
  };
}
