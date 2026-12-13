# Glean

## 第一次启动

1. `cp .env.example .env`，把 `INGEST_TOKEN` 填成自己的值。
2. `npm run up`：先以当前用户建好 `data/`，再构建并后台启动容器，等健康检查通过才返回。
3. `curl http://127.0.0.1:8791/health`，返回 `"status":"ok"` 即启动成功；停止用 `docker compose down`。

不要直接执行 `docker compose up`：`data/` 不存在时 Docker 会以 root 新建它，容器里的程序写不进去。
