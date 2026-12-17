import type { WorkTarget } from "@teros/shared"
import type { LoadedAppUi } from "./loadAppUi"

/** A tool result as the UI Bridge delivers it (`aa.toolResult`). */
export interface SurfaceToolResult {
  isError: boolean
  content?: string
  structuredContent?: unknown
}

/** @spec AAUI-REQ-5, AAUI-REQ-6, AAUI-REQ-7 */
export interface AgentAppSurfaceProps {
  app: LoadedAppUi
  /** The window (or element) of the app to mount, and its props. */
  mount: { kind: "window" | "renderer"; component: string; props: Record<string, unknown> }
  /** `aa.windows.open`: open another window of the same app. */
  onOpenWindow?: (window: string, props: Record<string, unknown>) => void
  /**
   * `aa.link.open` of a task or a decision of the app's own workspace. Without
   * it such a link opens as any other.
   * @spec AAWORK-REQ-5
   */
  onOpenWork?: (target: WorkTarget) => void
  /** Teros shows something over the surface; when it goes away the app gets the focus back. @spec AAWORK-REQ-6 */
  covered?: boolean
  /** A renderer's tool call: its arguments (`aa.toolInput`). @spec AAUI-REQ-7 */
  toolInput?: Record<string, unknown>
  /** A renderer's tool call: its result (`aa.toolResult`). @spec AAUI-REQ-7 */
  toolResult?: SurfaceToolResult
}
