import { EmptyState, Page } from "../../components/ui/ds/Page"

export type AgentActivityProps = {
  initialPeriod?: string
  initialFrom?: string
  initialTo?: string
}

export function AgentActivityContent(_props: AgentActivityProps) {
  return (
    <Page>
      <EmptyState icon="plugs" title="Not available in this edition." text="This install does not offer this window." />
    </Page>
  )
}
