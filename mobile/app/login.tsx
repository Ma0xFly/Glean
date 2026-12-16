import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { hasSession, login } from "../src/api";
import { useTheme } from "../src/theme";

const logoSource = require("../assets/images/glean-logo.png");

export default function LoginScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const [password, setPassword] = useState("");
  const [checking, setChecking] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 启动时先看 SecureStore 里有没有令牌；有就直接进主界面。
  useEffect(() => {
    let cancelled = false;
    hasSession()
      .then((hasToken) => {
        if (cancelled) return;
        if (hasToken) router.replace("/(tabs)");
        else setChecking(false);
      })
      .catch(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  const handleLogin = async () => {
    if (!password || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      // 服务端按原样比对口令，这里不 trim，避免吞掉口令里的有效空白。
      await login(password);
      router.replace("/(tabs)");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "登录失败");
    } finally {
      setSubmitting(false);
    }
  };

  if (checking) {
    return (
      <View style={[styles.screen, styles.center, { backgroundColor: colors.bg }]}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { backgroundColor: colors.bg }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <SafeAreaView style={styles.safe}>
        <View style={styles.content}>
          <Image source={logoSource} style={styles.logo} resizeMode="contain" />
          <Text style={[styles.brand, { color: colors.text }]}>Glean</Text>
          <Text style={[styles.subtitle, { color: colors.muted }]}>个人情报站，输入口令进入</Text>

          <TextInput
            testID="password-input"
            value={password}
            onChangeText={(text) => {
              setPassword(text);
              if (error) setError(null);
            }}
            placeholder="口令"
            placeholderTextColor={colors.muted}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="go"
            onSubmitEditing={() => void handleLogin()}
            editable={!submitting}
            style={[
              styles.input,
              {
                color: colors.text,
                backgroundColor: colors.card,
                borderColor: error ? colors.danger : colors.line,
              },
            ]}
            accessibilityLabel="口令"
          />

          {error ? (
            <Text style={[styles.error, { color: colors.danger }]} accessibilityRole="alert">
              {error}
            </Text>
          ) : null}

          <Pressable
            testID="login-button"
            onPress={() => void handleLogin()}
            disabled={!password || submitting}
            style={({ pressed }) => [
              styles.button,
              {
                backgroundColor: colors.accent,
                opacity: !password || submitting ? 0.45 : pressed ? 0.85 : 1,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel="登录"
          >
            {submitting ? (
              <ActivityIndicator color="#ffffff" />
            ) : (
              <Text style={styles.buttonText}>登录</Text>
            )}
          </Pressable>
        </View>
      </SafeAreaView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  center: {
    alignItems: "center",
    justifyContent: "center",
  },
  safe: {
    flex: 1,
  },
  content: {
    flex: 1,
    width: "100%",
    maxWidth: 380,
    alignSelf: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    paddingBottom: 40,
  },
  logo: {
    width: 72,
    height: 72,
    borderRadius: 18,
    alignSelf: "center",
    marginBottom: 12,
  },
  brand: {
    fontSize: 30,
    fontWeight: "700",
    textAlign: "center",
    letterSpacing: 0.3,
  },
  subtitle: {
    marginTop: 6,
    marginBottom: 28,
    fontSize: 14,
    textAlign: "center",
  },
  input: {
    minHeight: 50,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    fontSize: 16,
  },
  error: {
    marginTop: 8,
    fontSize: 13,
  },
  button: {
    marginTop: 18,
    minHeight: 50,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonText: {
    color: "#ffffff",
    fontSize: 16,
    fontWeight: "600",
  },
});
