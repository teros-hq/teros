import React from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { reportError } from "../lib/observability"
import { colors as semantic, surface, type Theme } from "./mca/primitives/colors"
import { FONT_SANS, FONT_SERIF } from "./mca/primitives/fonts"
import i18n from "i18next"

/**
 * Root error boundary (TER-418).
 *
 * React render errors are NOT caught by `window.onerror` nor by Sentry's
 * instrumentation: without an ErrorBoundary, a throw in any route
 * unmounts the WHOLE tree and the user sees a blank screen without Sentry
 * receiving anything. This boundary wraps the whole app and, on failure, reports the
 * error to Sentry (with the component stack to reproduce it) and shows an actionable
 * fallback instead of the white screen.
 *
 * The fallback uses plain React Native (not Tamagui): that way it keeps working even
 * when what failed is a provider in the tree (Tamagui, i18n, toast). The theme
 * is read from the persisted preference (`teros-ui-theme`) — no hooks or
 * providers — so the fallback follows the user's theme in light and dark.
 */

interface Props {
  children: React.ReactNode
}

interface State {
  hasError: boolean
}

/** The persisted theme, read without any provider (the tree may be broken). */
function readPersistedTheme(): Theme {
  try {
    if (Platform.OS === "web" && typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem("teros-ui-theme")
      if (raw) {
        const parsed = JSON.parse(raw)
        const theme = parsed?.state?.theme
        if (theme === "light" || theme === "dark") return theme
      }
      if (
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-color-scheme: light)").matches
      ) {
        return "light"
      }
    }
  } catch {
    // ignore — fall back to dark
  }
  return "dark"
}

export class RootErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false }

  static getDerivedStateFromError(): State {
    return { hasError: true }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    reportError(error, { extra: { componentStack: errorInfo.componentStack } })
    console.error("[RootErrorBoundary] Uncaught render error:", error, errorInfo)
  }

  private handleReload = (): void => {
    if (Platform.OS === "web" && typeof window !== "undefined") {
      window.location.reload()
      return
    }
    // On native there is no page reload: clear the state to retry the render.
    this.setState({ hasError: false })
  }

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children
    }
    const c = surface[readPersistedTheme()]
    return (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          backgroundColor: c.bgFrame,
        }}
      >
        <View
          style={[
            {
              width: "100%",
              maxWidth: 416,
              borderRadius: 24,
              backgroundColor: c.bgStep,
              paddingVertical: 36,
              paddingHorizontal: 36,
            },
            Platform.OS === "web" ? ({ boxShadow: c.elevRaised } as any) : null,
          ]}
        >
          <Text
            style={{
              fontFamily: FONT_SERIF,
              fontSize: 32,
              lineHeight: 36,
              letterSpacing: -0.48,
              fontWeight: "400",
              color: c.text,
              marginBottom: 10,
            }}
          >
            {i18n.t("errorBoundary.title")}
          </Text>
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: 13,
              lineHeight: 19,
              fontWeight: "400",
              color: c.text2,
              marginBottom: 24,
            }}
          >
            {i18n.t("errorBoundary.body")}
          </Text>
          <Pressable
            onPress={this.handleReload}
            accessibilityRole="button"
            accessibilityLabel={i18n.t("errorBoundary.reloadLabel")}
            style={({ pressed }) => [
              {
                alignSelf: "flex-start",
                height: 44,
                paddingHorizontal: 20,
                borderRadius: 100,
                backgroundColor: semantic.purple300,
                alignItems: "center",
                justifyContent: "center",
                transform: pressed ? [{ scale: 0.96 }] : undefined,
              },
              Platform.OS === "web" ? ({ cursor: "pointer" } as any) : null,
            ]}
          >
            <Text
              style={{ fontFamily: FONT_SANS, fontSize: 16, fontWeight: "400", color: "#FFFFFF" }}
            >
              {i18n.t("errorBoundary.reload")}
            </Text>
          </Pressable>
        </View>
      </View>
    )
  }
}
