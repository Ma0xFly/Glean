import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { getThemePreference, resolvedTheme, setThemePreference } from "../app/components/theme.ts";

interface FakeBrowser {
  storage: Map<string, string>;
  setSystemDark(matches: boolean): void;
}

/** 只提供 theme.ts 用到的浏览器能力；每个测试安装后自动还原，避免污染其他测试。 */
function installBrowser(t: TestContext, initial: Record<string, string> = {}, systemDark = false): FakeBrowser {
  const storage = new Map(Object.entries(initial));
  let dark = systemDark;
  const fakeWindow = {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, String(value));
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
    },
    matchMedia: (query: string) => ({
      matches: query === "(prefers-color-scheme: dark)" ? dark : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    dispatchEvent: () => true,
  };
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true, writable: true });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });
  return {
    storage,
    setSystemDark: (matches) => {
      dark = matches;
    },
  };
}

test("主题偏好只存 light/dark，清除偏好等于跟随系统", (t) => {
  const browser = installBrowser(t);

  assert.equal(getThemePreference(), null, "没存过偏好时返回 null");

  setThemePreference("light");
  assert.equal(browser.storage.get("glean-theme"), "light");
  assert.equal(getThemePreference(), "light");

  setThemePreference("dark");
  assert.equal(browser.storage.get("glean-theme"), "dark");
  assert.equal(getThemePreference(), "dark");

  // 自动档不能写成 auto 之类的第三个值，否则内联启动脚本和旧读取逻辑会认不出。
  setThemePreference(null);
  assert.equal(browser.storage.has("glean-theme"), false, "选自动要删掉 glean-theme");
  assert.equal(getThemePreference(), null);
});

test("没有偏好或存储值无效时按系统深浅解析，明确偏好不受系统影响", (t) => {
  const browser = installBrowser(t, {}, true);
  assert.equal(resolvedTheme(getThemePreference()), "dark", "系统深色且无偏好时用深色");

  browser.setSystemDark(false);
  assert.equal(resolvedTheme(getThemePreference()), "light", "系统浅色且无偏好时用浅色");

  browser.storage.set("glean-theme", "auto");
  assert.equal(getThemePreference(), null, "旧数据或手写非法值按自动处理");
  browser.setSystemDark(true);
  assert.equal(resolvedTheme(getThemePreference()), "dark");

  assert.equal(resolvedTheme("light"), "light", "明确浅色不被系统深色覆盖");
  browser.setSystemDark(false);
  assert.equal(resolvedTheme("dark"), "dark", "明确深色不被系统浅色覆盖");
});
