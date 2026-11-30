import { EmptyState, Page } from "../../components/ui/ds/Page"

export type SessionTraceWindowProps = { sessionUsageId?: string }

export function SessionTraceWindowContent(_props: SessionTraceWindowProps) {
  return (
    <Page>
      <EmptyState icon="plugs" title="Not available in this edition." text="This install does not offer this window." />
    </Page>
  )
}
