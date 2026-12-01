import React from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { reportError } from "../lib/observability"
import { T } from "./ui/ds"

/**
 * Which piece of a conversation a boundary isolates.
 *
 * @spec RISO-REQ-7
 */
export type RenderBoundaryKind = "tool-card" | "default-tool-card" | "message"

interface RenderBoundaryProps {
  kind: RenderBoundaryKind
  /**
   * The identity of the data being drawn. A failed piece is rendered again
   * only when this value changes (compared with `Object.is`).
   */
  resetKey: unknown
  /** What takes the place of the piece when it throws while rendering. */
  fallback: () => React.ReactNode
  /** The app that owns the tool card. Tool cards only. */
  mcaId?: string
  /** The tool of the card. Tool cards only. */
  toolName?: string
  children: React.ReactNode
}

/** The failure has just been caught and its `resetKey` is not recorded yet. */
const UNRECORDED = Symbol("unrecorded")

interface RenderBoundaryState {
  failed: boolean
  /** `resetKey` at the moment of the failure. */
  failedKey: unknown
}

/**
 * Isolates one piece of a conversation: when the piece throws while rendering,
 * only the piece is replaced by `fallback`. It adds no element of its own.
 *
 * @spec RISO-REQ-1
 * @spec RISO-REQ-5
 * @spec RISO-REQ-6
 * @spec RISO-REQ-7
 * @spec RISO-NFR-1
 */
export class RenderBoundary extends React.Component<RenderBoundaryProps, RenderBoundaryState> {
  state: RenderBoundaryState = { failed: false, failedKey: undefined }

  /** One report per failed piece, however many times it is tried again. */
  private reported = false

  static getDerivedStateFromProps(
    props: RenderBoundaryProps,
    state: RenderBoundaryState,
  ): Partial<RenderBoundaryState> | null {
    if (!state.failed) return null
    // `getDerivedStateFromError` cannot see the props: the key is recorded here,
    // on the render that follows the failure.
    if (state.failedKey === UNRECORDED) return { failedKey: props.resetKey }
    if (!Object.is(props.resetKey, state.failedKey)) {
      return { failed: false, failedKey: undefined }
    }
    return null
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    if (this.reported) return
    this.reported = true
    // Identifiers only: never the tool's input or output, nor the message.
    const context: Record<string, string> = {
      boundary: this.props.kind,
      componentStack: errorInfo.componentStack ?? "",
    }
    if (this.props.mcaId) context.mcaId = this.props.mcaId
    if (this.props.toolName) context.toolName = this.props.toolName
    reportError(error, { extra: context })
  }

  static getDerivedStateFromError(): Partial<RenderBoundaryState> {
    return { failed: true, failedKey: UNRECORDED }
  }

  render(): React.ReactNode {
    return this.state.failed ? this.props.fallback() : this.props.children
  }
}

/**
 * The line under the default card that stands in for an app's own card.
 *
 * @spec RISO-REQ-2
 */
export function ToolViewFailedNotice() {
  const { t } = useTranslation()
  return (
    <T step="12" tone="text3" style={{ marginTop: 4 }}>
      {t("errors.toolViewFailed")}
    </T>
  )
}

/**
 * What is left of a tool card when the default card throws too.
 *
 * @spec RISO-REQ-4
 */
export function ToolNotDisplayedNotice({ toolName }: { toolName: string }) {
  const { t } = useTranslation()
  return (
    <T step="12" tone="text3">
      {t("errors.toolNotDisplayed", { tool: toolName })}
    </T>
  )
}

/**
 * What takes the place of a message that throws while rendering.
 *
 * @spec RISO-REQ-5
 */
export function MessageNotDisplayedNotice() {
  const { t } = useTranslation()
  return (
    <View
      style={{ width: "100%", alignItems: "center", paddingVertical: 8, paddingHorizontal: 16 }}
    >
      <T step="12" tone="text3">
        {t("errors.messageNotDisplayed")}
      </T>
    </View>
  )
}
