import type { RunCodeReport } from "@teros/shared"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import type { ToolCall } from "../chat/bubbles/types"
import { T } from "../ui/ds/Text"
import { CodeBlock } from "./CodeBlock"
import { McaIcon } from "./McaIcon"
import { formatOutput } from "./primitives/formatOutput"
import { ToolLine } from "./primitives/ToolLine"

/** One tool of the run and how it went. */
interface Read {
  key: string
  app: string
  tool: string
  mcaId?: string
  times: number
  failed: number
}

function reportOf(tool: ToolCall): RunCodeReport | null {
  const report = tool.structuredContent as RunCodeReport | undefined
  return report?.kind === "run-code" ? report : null
}

/**
 * The answer the model got: `{ result, log, calls }`, with the error on a line
 * before it when the run failed. Null when it was cut.
 */
function answerOf(
  text: string,
): { error?: string; result?: unknown; log?: string[]; calls?: Record<string, number> } | null {
  const failed = text.startsWith("Error: ")
  const at = failed ? text.lastIndexOf("\n{") : 0
  try {
    const answer = JSON.parse(failed ? text.slice(at + 1) : text)
    return failed ? { ...answer, error: text.slice("Error: ".length, at) } : answer
  } catch {
    return null
  }
}

function readsOf(report: RunCodeReport | null, calls: Record<string, number> = {}): Read[] {
  const reads = new Map<string, Read>()
  for (const { app, tool, mcaId, status } of report?.calls ?? []) {
    const key = `${app}.${tool}`
    const read = reads.get(key) ?? { key, app, tool, mcaId, times: 0, failed: 0 }
    read.times++
    if (status === "failed") read.failed++
    reads.set(key, read)
  }
  if (report) return [...reads.values()]
  // A failed run is stored without its report: the answer still has the counts.
  return Object.entries(calls).map(([key, times]) => {
    const dot = key.lastIndexOf(".")
    return { key, app: key.slice(0, dot), tool: key.slice(dot + 1), times, failed: 0 }
  })
}

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <T step="codenote" tone="text3">
        {title}
      </T>
      {children}
    </View>
  )
}

/**
 * A program of the agent in the conversation: one line that says what it looks for
 * and counts its calls while it runs; opened, what it read, the program and what
 * came out.
 *
 * @spec RUNC-REQ-8
 */
export function RunCodeCard({ tool }: { tool: ToolCall }) {
  const { t } = useTranslation()
  const { purpose, code } = (tool.input ?? {}) as { purpose?: string; code?: string }
  const report = reportOf(tool)
  const text = tool.status === "failed" ? (tool.error ?? tool.output) : tool.output
  const answer = text ? answerOf(text) : null
  const reads = readsOf(report, answer?.calls)
  const calls = reads.reduce((sum, read) => sum + read.times, 0)
  const log = report?.log.length ? report.log : answer?.log
  const error = tool.status === "failed" ? (answer?.error ?? text) : undefined

  return (
    <ToolLine
      status={tool.status}
      label={purpose?.trim() || t("runCode.title")}
      argument={calls > 0 ? t("runCode.calls", { count: calls }) : undefined}
      expectedMs={15_000}
    >
      {error ? (
        <Part title={t("runCode.error")}>
          <T step="sm" tone="danger" selectable>
            {error}
          </T>
        </Part>
      ) : null}
      {reads.length > 0 ? (
        <Part title={t("runCode.apps")}>
          {reads.map((read) => (
            <View key={read.key} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              {read.mcaId ? (
                <McaIcon
                  icon={`${read.mcaId}/icon.svg`}
                  mcaId={read.mcaId}
                  size={14}
                  borderRadius={2}
                />
              ) : null}
              <T step="sm" ellipsis style={{ flexShrink: 1 }}>
                {read.app}
              </T>
              <T step="code" tone="text2" ellipsis style={{ flexShrink: 1 }}>
                {read.tool}
              </T>
              <T step="sm" tone="text3">
                {t("runCode.times", { count: read.times })}
              </T>
              {read.failed > 0 ? (
                <T step="sm" tone="danger">
                  {t("runCode.failed", { count: read.failed })}
                </T>
              ) : null}
            </View>
          ))}
        </Part>
      ) : null}
      {tool.status === "completed" && text && answer?.result !== null ? (
        <Part title={t("runCode.result")}>
          <CodeBlock
            code={answer ? JSON.stringify(answer.result, null, 2) : formatOutput(text)}
            language="json"
            maxHeight={240}
          />
        </Part>
      ) : null}
      {log?.length ? (
        <Part title={t("runCode.notes")}>
          <T step="code" tone="text2" selectable>
            {log.join("\n")}
          </T>
        </Part>
      ) : null}
      {code ? (
        <Part title={t("runCode.program")}>
          <CodeBlock code={code} language="typescript" maxHeight={240} />
        </Part>
      ) : null}
    </ToolLine>
  )
}
