import { readFileSync } from "node:fs";

// 从 app/app.css 直接读取两套主题 token，避免脚本和样式各维护一份颜色。
const css = readFileSync(new URL("../app/app.css", import.meta.url), "utf8");

function extractBlock(startPattern) {
  const match = css.match(startPattern);
  if (!match) throw new Error(`找不到样式块：${startPattern}`);
  return match[1];
}

function parseTokens(block) {
  const tokens = {};
  for (const match of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    tokens[match[1]] = match[2].trim();
  }
  return tokens;
}

function resolve(tokens, name, seen = new Set()) {
  const value = tokens[`--${name}`];
  if (!value) throw new Error(`缺少 token：--${name}`);
  const variable = value.match(/^var\((--[\w-]+)\)$/);
  if (!variable) return value;
  if (seen.has(name)) throw new Error(`token 循环引用：--${name}`);
  seen.add(name);
  return resolve(tokens, variable[1].slice(2), seen);
}

function rgb(hex) {
  const value = hex.replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(value)) throw new Error(`不是 6 位十六进制颜色：${hex}`);
  const number = Number.parseInt(value, 16);
  return [(number >> 16) & 255, (number >> 8) & 255, number & 255];
}

function luminance(hex) {
  const [r, g, b] = rgb(hex).map((channel) => {
    const scaled = channel / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(foreground, background) {
  const a = luminance(foreground);
  const b = luminance(background);
  const [light, dark] = a > b ? [a, b] : [b, a];
  return (light + 0.05) / (dark + 0.05);
}

const themes = {
  light: parseTokens(extractBlock(/:root\s*\{([\s\S]*?)\n\}/)),
  dark: parseTokens(extractBlock(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)),
};

const foregrounds = ["ink", "ink-2", "ink-3", "ink-4", "accent", "read-ink"];
const backgrounds = ["bg", "surface", "read-bg"];
const MIN_RATIO = 4.5;
let failures = 0;

for (const [themeName, tokens] of Object.entries(themes)) {
  console.log(`\n[${themeName}]`);
  for (const foreground of foregrounds) {
    for (const background of backgrounds) {
      const value = ratio(resolve(tokens, foreground), resolve(tokens, background));
      const ok = value >= MIN_RATIO;
      if (!ok) failures += 1;
      console.log(
        `${foreground} on ${background}: ${value.toFixed(2)}:1 ${ok ? "OK" : "FAIL"}`,
      );
    }
  }
}

console.log(`\nfailures=${failures}`);
if (failures > 0) process.exit(1);
