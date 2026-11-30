import type React from "react"

export type CloudProfileMode = never

export function renderCloudProfileMode(_mode: string, _cloudEdition: boolean, _onBack: () => void): React.ReactNode {
  return null
}

export function ProfileCloudRows(_props: { cloudEdition: boolean; onOpen: (mode: CloudProfileMode) => void }) {
  return null
}
