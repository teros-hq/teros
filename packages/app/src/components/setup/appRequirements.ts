import type { Requirement, SetupStatus } from "@teros/shared"

export function appRequirementFor(status: SetupStatus | null | undefined, mcaId: string): Requirement | undefined {
  const reqs = status?.requirements ?? []
  return (
    reqs.find((r) => r.id === `app.${mcaId}`) ?? reqs.find((r) => r.kind === "app" && r.members?.includes(mcaId))
  )
}

export function appNeedsSetup(status: SetupStatus | null | undefined, mcaId: string): Requirement | undefined {
  const r = appRequirementFor(status, mcaId)
  return r && r.state !== "ready" ? r : undefined
}

export function pendingAppIds(status: SetupStatus | null | undefined): string[] {
  if (!status?.isAdmin || status.edition === "cloud") return []
  return status.requirements
    .filter((r) => r.kind === "app" && r.state !== "ready")
    .flatMap((r) => r.members ?? [r.id.replace(/^app\./, "")])
}

export function isSignInRequirement(r: Pick<Requirement, "id">): boolean {
  return r.id.startsWith("signin.")
}
