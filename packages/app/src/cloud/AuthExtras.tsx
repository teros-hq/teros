import type { TFunction } from "i18next"
import type React from "react"

export interface AccessGateCopy {
  badge: string
  title: string
  description: string
  whatNow: string
  bullets: Array<{ icon: string; text: string }>
}

export function cloudAuthFooterNote(_t: TFunction): string | null {
  return null
}

export function CloudLoginHelp(_props: { t: TFunction }): React.ReactElement | null {
  return null
}

export function cloudAccessGateCopy(_t: TFunction): AccessGateCopy | null {
  return null
}

export const CLOUD_AUTH_MESSAGES: Array<{ text: string; key: string }> = []
