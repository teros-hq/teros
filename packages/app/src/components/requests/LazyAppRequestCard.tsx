/** The card loaded when the first request is drawn: it brings the Composer with its recorder. */
import { type ComponentProps, Suspense } from "react"
import { lazyWithRetry } from "../../lib/lazyWithRetry"

const Loaded = lazyWithRetry(() =>
  import("./AppRequestCard").then((m) => ({ default: m.AppRequestCard })),
)

/** @spec PREQ-REQ-6 */
export function LazyAppRequestCard(props: ComponentProps<typeof Loaded>) {
  return (
    <Suspense fallback={null}>
      <Loaded {...props} />
    </Suspense>
  )
}
