/**
 * The card loaded when the first decision is drawn: it brings the Composer with
 * its recorder, which a tool call or a task without decisions does not need.
 */
import { type ComponentProps, Suspense } from "react"
import { lazyWithRetry } from "../../lib/lazyWithRetry"

const Loaded = lazyWithRetry(() =>
  import("./DecisionCard").then((m) => ({ default: m.DecisionCard })),
)

/** @spec DECI-REQ-8 */
export function LazyDecisionCard(props: ComponentProps<typeof Loaded>) {
  return (
    <Suspense fallback={null}>
      <Loaded {...props} />
    </Suspense>
  )
}
