import { EmptyState, Page } from "../../components/ui/ds/Page"

export function LatitudeSignalsWindowContent() {
  return (
    <Page>
      <EmptyState icon="plugs" title="Not available in this edition." text="This install does not offer this window." />
    </Page>
  )
}
