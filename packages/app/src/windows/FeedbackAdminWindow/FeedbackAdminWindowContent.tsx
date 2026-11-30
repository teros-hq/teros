import { EmptyState, Page } from "../../components/ui/ds/Page"
import type { FeedbackAdminWindowProps } from "./definition"

export function FeedbackAdminWindowContent(_props: FeedbackAdminWindowProps & { windowId: string }) {
  return (
    <Page>
      <EmptyState icon="plugs" title="Not available in this edition." text="This install does not offer this window." />
    </Page>
  )
}
