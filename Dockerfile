# syntax=docker/dockerfile:1

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json react-router.config.ts vite.config.ts ./
COPY app ./app
# app/routes 静态导入 src/server 的同一套业务函数，构建时同样需要源码；
# 与 app 相邻拷贝，改路由或改服务端都会一起失效这一层。
COPY src ./src
# public/（图标、favicon）要由构建拷进 build/client，否则生产镜像里静态文件会 404。
COPY public ./public
RUN npm run build

FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
# 生产镜像不装 devDependencies；后端直接运行 .ts，网页用构建产物。
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY --from=build /app/build ./build
# cap_drop: ALL 去掉了 CAP_DAC_OVERRIDE，root 也绕不过挂载目录的属主权限；
# 用镜像自带的 node 用户运行，要求宿主上的 ./data 对该 uid（默认 1000）可写。
USER node
EXPOSE 8791
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8791/health >/dev/null || exit 1
CMD ["node", "src/server/index.ts"]
