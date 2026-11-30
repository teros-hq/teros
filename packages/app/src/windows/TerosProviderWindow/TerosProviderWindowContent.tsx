import { EmptyState, Page } from "../../components/ui/ds/Page"
import type { TerosProviderWindowProps } from "./definition"

export function TerosProviderWindowContent(_props: TerosProviderWindowProps & { windowId: string }) {
  return (
    <Page>
      <EmptyState icon="plugs" title="Not available in this edition." text="This install does not offer this window." />
    </Page>
  )
}
