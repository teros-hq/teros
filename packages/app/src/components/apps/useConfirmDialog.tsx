import { type ReactNode, useCallback, useState } from "react"
import { ConfirmDialog } from "../../windows/UsersWindow/detail/ConfirmDialog"

export interface ConfirmRequest {
  title: string
  body?: ReactNode
  confirmLabel: string
  cancelLabel: string
  tone?: "default" | "danger"
}

export type AskToConfirm = (request: ConfirmRequest) => Promise<boolean>

export function useConfirmDialog(): { ask: AskToConfirm; dialog: ReactNode } {
  const [pending, setPending] = useState<(ConfirmRequest & { resolve: (ok: boolean) => void }) | null>(null)

  const ask = useCallback<AskToConfirm>(
    (request) => new Promise<boolean>((resolve) => setPending({ ...request, resolve })),
    [],
  )

  const close = (ok: boolean) => {
    pending?.resolve(ok)
    setPending(null)
  }

  const dialog = (
    <ConfirmDialog
      open={pending !== null}
      title={pending?.title ?? ""}
      body={pending?.body}
      confirmLabel={pending?.confirmLabel ?? ""}
      cancelLabel={pending?.cancelLabel ?? ""}
      tone={pending?.tone}
      onConfirm={() => close(true)}
      onCancel={() => close(false)}
    />
  )

  return { ask, dialog }
}
