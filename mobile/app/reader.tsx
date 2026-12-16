import { Ionicons } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import * as Linking from "expo-linking";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState, type ComponentProps, type ComponentType, type Ref } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  ToastAndroid,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { canOpenWechatApp, isHttpUrl, openWechatApp } from "../src/deeplink";
import { useTheme } from "../src/theme";

// 普通 Chrome Mobile UA，不能带 WebView 的 "; wv" 标记；微信风控更容易拦 WebView UA。
const READER_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

/**
 * 「用微信打开」的页面脚本：文章页点公众号名会弹「即将前往微信打开此内容」，点「前往」后
 * 页面拿 weixin://dl/business/?ticket=… 票据交给微信，微信里打开同一篇文章。
 * 这个票据只能由文章页向微信服务器换（我们 App 没法凭空生成），所以在 WebView 里模拟这两次点击；
 * 没找到元素/弹窗时回报 ok=false，由原生侧回落“复制链接 + 打开微信”。
 */
const WECHAT_JUMP_SCRIPT = `(function () {
  function post(ok) {
    try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: "glean:wechat-jump", ok: ok })); } catch (e) {}
  }
  function findGo() {
    var btns = Array.prototype.slice.call(document.querySelectorAll(".weui-dialog__btn"));
    return btns.filter(function (b) { return (b.textContent || "").indexOf("前往") >= 0; })[0] || document.querySelector(".weui-dialog__btn_primary");
  }
  var rounds = 0;
  function attempt() {
    var el = document.querySelector("#js_name") || document.querySelector("#profileBt a");
    if (!el) {
      rounds += 1;
      if (rounds < 25) { setTimeout(attempt, 200); return; } // 页面还没渲染好/脚本未就绪，等最多 5 秒
      post(false);
      return;
    }
    el.click();
    var waited = 0;
    var timer = setInterval(function () {
      var go = findGo();
      if (go) { clearInterval(timer); go.click(); post(true); return; }
      waited += 1;
      if (waited >= 12) { // 弹窗 1.8 秒没出来：可能点击时页面脚本还没绑定，再点几次
        clearInterval(timer);
        rounds += 1;
        if (rounds < 4) setTimeout(attempt, 200);
        else post(false);
      }
    }, 150);
  }
  attempt();
})(); true;`;

type WebViewHandle = { injectJavaScript: (code: string) => void };
// react-native-webview 14 的 WebView 类型是普通 FC（没声明 ref），运行时是 forwardRef；
// 这里补一个带 ref 的别名，只给 readers 的 injectJavaScript 用。
const ReaderWebView = WebView as unknown as ComponentType<
  ComponentProps<typeof WebView> & { ref?: Ref<WebViewHandle | null> }
>;

function notify(message: string): void {
  if (Platform.OS === "android") {
    ToastAndroid.show(message, ToastAndroid.SHORT);
  } else {
    Alert.alert("", message);
  }
}

function MenuItem({
  testID,
  icon,
  label,
  onPress,
}: {
  testID: string;
  icon: React.ComponentProps<typeof Ionicons>["name"];
  label: string;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      style={({ pressed }) => [
        styles.menuItem,
        { borderBottomColor: colors.line, backgroundColor: pressed ? colors.readBg : "transparent" },
      ]}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Ionicons name={icon} size={22} color={colors.text} />
      <Text style={[styles.menuItemText, { color: colors.text }]}>{label}</Text>
    </Pressable>
  );
}

export default function ReaderScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ url?: string | string[]; title?: string | string[]; auto?: string | string[] }>();
  const rawUrl = Array.isArray(params.url) ? params.url[0] : params.url;
  const rawTitle = Array.isArray(params.title) ? params.title[0] : params.title;
  const rawAuto = Array.isArray(params.auto) ? params.auto[0] : params.auto;
  const autoJump = rawAuto === "wechat";
  const trimmedUrl = rawUrl?.trim() ?? "";
  const url = trimmedUrl && isHttpUrl(trimmedUrl) ? trimmedUrl : null;
  const title = rawTitle?.trim() || "公众号文章";

  const [menuOpen, setMenuOpen] = useState(false);
  const [loading, setLoading] = useState(url !== null);
  const [error, setError] = useState<string | null>(url ? null : "缺少有效的文章链接");
  const [reloadKey, setReloadKey] = useState(0);
  const webRef = useRef<WebViewHandle | null>(null);
  const previousUrlRef = useRef<string | null>(url);
  const autoDoneRef = useRef(false);
  const autoInFlightRef = useRef(false);
  const autoTriedRef = useRef(false);

  useEffect(() => {
    // 同一个阅读页实例收到新的 url（如系统分享/deep link 复用路由）时，清掉旧错误并重新加载。
    if (previousUrlRef.current === url) return;
    previousUrlRef.current = url;
    autoDoneRef.current = false;
    autoInFlightRef.current = false;
    autoTriedRef.current = false;
    setMenuOpen(false);
    setError(url ? null : "缺少有效的文章链接");
    setLoading(url !== null);
    setReloadKey((value) => value + 1);
  }, [url]);

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  const retry = () => {
    if (!url) return;
    setError(null);
    setLoading(true);
    setReloadKey((value) => value + 1);
  };

  const copyLink = async () => {
    setMenuOpen(false);
    if (!url) return;
    try {
      await Clipboard.setStringAsync(url);
      notify("已复制链接");
    } catch {
      notify("复制失败");
    }
  };

  // 兜底：复制链接后打开微信首页（页面没按预期弹出「前往微信」弹窗时用）。
  const copyAndOpenWechat = async () => {
    if (!url) return;
    try {
      await Clipboard.setStringAsync(url);
    } catch {
      notify("复制失败");
      return;
    }

    const canOpenWechat = await canOpenWechatApp();
    if (!canOpenWechat) {
      notify("已复制链接（未安装微信）");
      return;
    }

    notify("已复制链接，去微信粘贴打开");
    const opened = await openWechatApp();
    if (!opened) notify("未安装微信，已复制链接");
  };

  const openInWechat = async () => {
    setMenuOpen(false);
    if (!url) return;
    if (!webRef.current) {
      await copyAndOpenWechat();
      return;
    }
    autoTriedRef.current = false;
    webRef.current.injectJavaScript(WECHAT_JUMP_SCRIPT);
  };

  // 点标题进阅读页（auto=wechat）时自动跳微信：每次页面加载完都试（文章页可能先跳一次 URL；
  // 脚本自己会等元素、重试点击），直到成功或重试次数用尽；失败就留在阅读页直接看（提示一句）。
  const handleLoadEnd = () => {
    setLoading(false);
    if (!autoJump || autoDoneRef.current || autoInFlightRef.current) return;
    if (!webRef.current) return;
    autoInFlightRef.current = true;
    autoTriedRef.current = true;
    webRef.current.injectJavaScript(WECHAT_JUMP_SCRIPT);
  };

  const openInBrowser = async () => {
    setMenuOpen(false);
    if (!url) return;
    try {
      await Linking.openURL(url);
    } catch {
      notify("无法打开浏览器");
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <View style={[styles.topBar, { paddingTop: insets.top + 4, backgroundColor: colors.bg }]}>
        <Pressable
          testID="reader-back"
          onPress={goBack}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="返回"
          hitSlop={4}
        >
          <Ionicons name="chevron-back" size={26} color={colors.text} />
        </Pressable>
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
          {title}
        </Text>
        <Pressable
          testID="reader-menu-button"
          onPress={() => setMenuOpen(true)}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="更多操作"
          hitSlop={4}
        >
          <Ionicons name="ellipsis-horizontal" size={24} color={colors.text} />
        </Pressable>
      </View>

      <View style={styles.body}>
        {error ? (
          <View style={styles.center}>
            <Ionicons name="cloud-offline-outline" size={38} color={colors.muted} />
            <Text style={[styles.errorTitle, { color: colors.text }]}>页面加载失败</Text>
            <Text style={[styles.errorText, { color: colors.muted }]}>{error}</Text>
            <Pressable
              testID="reader-retry"
              onPress={retry}
              style={[styles.primaryButton, { backgroundColor: colors.accent }]}
              accessibilityRole="button"
              accessibilityLabel="重试"
            >
              <Text style={[styles.primaryButtonText, { color: colors.bg }]}>重试</Text>
            </Pressable>
            <View style={styles.errorActions}>
              <Pressable
                testID="reader-error-copy"
                onPress={() => void copyLink()}
                style={[styles.secondaryButton, { borderColor: colors.line }]}
                accessibilityRole="button"
                accessibilityLabel="复制链接"
              >
                <Text style={[styles.secondaryButtonText, { color: colors.text }]}>复制链接</Text>
              </Pressable>
              <Pressable
                testID="reader-error-browser"
                onPress={() => void openInBrowser()}
                style={[styles.secondaryButton, { borderColor: colors.line }]}
                accessibilityRole="button"
                accessibilityLabel="在浏览器打开"
              >
                <Text style={[styles.secondaryButtonText, { color: colors.text }]}>在浏览器打开</Text>
              </Pressable>
            </View>
          </View>
        ) : url ? (
          <>
            <ReaderWebView
              key={reloadKey}
              {...{ ref: webRef }}
              testID="reader-webview"
              source={{ uri: url }}
              userAgent={READER_USER_AGENT}
              setSupportMultipleWindows={false}
              style={[styles.webview, { backgroundColor: colors.bg }]}
              onMessage={(event) => {
                try {
                  const msg = JSON.parse(event.nativeEvent.data) as { type?: string; ok?: boolean };
                  if (msg?.type !== "glean:wechat-jump") return;
                  const wasAuto = autoTriedRef.current;
                  autoTriedRef.current = false;
                  autoInFlightRef.current = false;
                  if (msg.ok) {
                    autoDoneRef.current = true;
                    if (!wasAuto) notify("已交给微信打开");
                    return;
                  }
                  if (wasAuto) notify("未能自动跳微信，已在阅读页打开");
                  else void copyAndOpenWechat();
                } catch {
                  // 站点自己的 postMessage，忽略。
                }
              }}
              onLoadStart={() => setLoading(true)}
              onLoadEnd={handleLoadEnd}
              onError={(event) => {
                setLoading(false);
                setError(event.nativeEvent.description?.trim() || "网络连接失败");
              }}
            />
            {loading ? (
              <View style={[styles.loadingOverlay, { backgroundColor: colors.bg }]}>
                <ActivityIndicator color={colors.accent} />
                <Text style={[styles.loadingText, { color: colors.muted }]}>加载中…</Text>
              </View>
            ) : null}
          </>
        ) : null}
      </View>

      <Modal
        visible={menuOpen}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setMenuOpen(false)}
      >
        <View style={styles.overlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setMenuOpen(false)}
            accessibilityLabel="关闭菜单"
          />
          <View style={[styles.sheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 14 }]}>
            <View style={styles.handleWrap}>
              <View style={[styles.handle, { backgroundColor: colors.line }]} />
            </View>
            <Text style={[styles.menuTitle, { color: colors.muted }]}>文章链接</Text>
            <MenuItem
              testID="menu-copy-link"
              icon="copy-outline"
              label="复制链接"
              onPress={() => void copyLink()}
            />
            <MenuItem
              testID="menu-open-wechat"
              icon="chatbubble-ellipses-outline"
              label="用微信打开"
              onPress={() => void openInWechat()}
            />
            <MenuItem
              testID="menu-open-browser"
              icon="globe-outline"
              label="在浏览器打开"
              onPress={() => void openInBrowser()}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingBottom: 4,
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
  },
  title: {
    flex: 1,
    marginHorizontal: 4,
    fontSize: 16,
    fontWeight: "600",
    textAlign: "center",
  },
  body: {
    flex: 1,
  },
  webview: {
    flex: 1,
  },
  loadingOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  loadingText: {
    fontSize: 13,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    gap: 12,
  },
  errorTitle: {
    fontSize: 17,
    fontWeight: "600",
  },
  errorText: {
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: "center",
  },
  primaryButton: {
    minWidth: 140,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    paddingHorizontal: 18,
    marginTop: 4,
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: "600",
  },
  errorActions: {
    flexDirection: "row",
    gap: 10,
  },
  secondaryButton: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 14,
  },
  secondaryButtonText: {
    fontSize: 14,
    fontWeight: "500",
  },
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0, 0, 0, 0.45)",
  },
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 16,
    paddingTop: 6,
  },
  handleWrap: {
    alignItems: "center",
    paddingVertical: 6,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
  menuTitle: {
    fontSize: 12,
    fontWeight: "600",
    paddingHorizontal: 4,
    paddingBottom: 4,
  },
  menuItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 52,
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  menuItemText: {
    fontSize: 16,
  },
});
