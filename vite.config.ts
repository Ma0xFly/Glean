import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// 开发时由 src/server/index.ts 以中间件模式加载这份配置，页面和接口共用同一个进程。
export default defineConfig({
  plugins: [tailwindcss(), reactRouter()],
});
