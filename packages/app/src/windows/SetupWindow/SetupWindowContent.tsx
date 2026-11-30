import type { Requirement } from "@teros/shared"
import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { RequirementList } from "../../components/setup/RequirementList"
import { isSignInRequirement } from "../../components/setup/appRequirements"
import { FullscreenLoader } from "../../components/ui"
import { Badge, Btn, Note, Page, PageHead, SectionLabel } from "../../components/ui/ds"
import { useSetupStore } from "../../store/setupStore"
import { useTilingStore } from "../../store/tilingStore"
import type { SetupWindowProps } from "./definition"
import { SetupRowBody } from "./SetupRowBody"
import { TelemetryPanel } from "./TelemetryPanel"

type Props = SetupWindowProps & { windowId: string }

export function SetupWindowContent({ focus }: Props) {
  const { t } = useTranslation()
  const status = useSetupStore((s) => s.status)
  const loading = useSetupStore((s) => s.loading)
  const refresh = useSetupStore((s) => s.refresh)
  const openWindow = useTilingStore((s) => s.openWindow)
  const [expanded, setExpanded] = useState<string | null>(focus ?? null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    refresh().then((s) => {
      if (!s) setError("unreachable")
    })
  }, [refresh])

  const groups = useMemo(() => {
    const reqs = status?.requirements ?? []
    const features = reqs.filter((r) => r.kind === "feature")
    return {
      required: features.filter((r) => r.level === "required"),
      recommended: features.filter((r) => r.level === "recommended"),
      optional: features.filter((r) => r.level === "optional" && !isSignInRequirement(r)),
    }
  }, [status])

  const toggle = (id: string) => setExpanded((cur) => (cur === id ? null : id))

  const renderAction = (r: Requirement) => {
    if (r.fix?.kind === "open" && r.fix.where === "providers" && (r.state !== "ready" || r.level === "required")) {
      return (
        <Btn size="sm" variant="sec" onPress={() => openWindow("providers", {}, false)}>
          {t("setup.actions.openProviders")}
        </Btn>
      )
    }
    return null
  }

  const renderBody = (r: Requirement) => <SetupRowBody item={r} onSaved={() => void refresh()} />

  if (!status && !error) return <FullscreenLoader />

  if (!status) {
    return (
      <Page narrow>
        <PageHead eyebrow={t("setup.subtitle")} title={t("setup.title")} />
        <Note tone="red" icon="warning-circle">
          {t("setup.loadFailed", { message: error })}
        </Note>
      </Page>
    )
  }

  const cloud = status.edition === "cloud"

  return (
    <Page narrow>
      <PageHead
        eyebrow={t("setup.subtitle")}
        title={t("setup.title")}
        lead={cloud ? t("setup.leadCloud") : t("setup.lead")}
        eyebrowRight={
          <Badge tone={status.summary.ready === status.summary.total ? "g" : "a"} sm>
            {t("setup.readyCount", { ready: status.summary.ready, total: status.summary.total })}
          </Badge>
        }
        actions={
          <Btn size="sm" variant="ghost" icon="arrow-clockwise" loading={loading} onPress={() => void refresh()}>
            {t("setup.refresh")}
          </Btn>
        }
      />

      <View style={{ gap: 28 }}>
        {groups.required.length > 0 ? (
          <View testID="setup-section-required">
            <SectionLabel label={t("setup.sections.required")} />
            <RequirementList
              items={groups.required}
              expandedId={expanded}
              onToggle={toggle}
              renderAction={renderAction}
              renderBody={renderBody}
            />
          </View>
        ) : null}

        <View testID="setup-section-recommended">
          <SectionLabel label={t("setup.sections.recommended")} />
          <RequirementList
            items={groups.recommended}
            expandedId={expanded}
            onToggle={toggle}
            renderAction={renderAction}
            renderBody={renderBody}
          />
        </View>

        <View testID="setup-section-optional">
          <SectionLabel label={t("setup.sections.optional")} />
          <RequirementList items={groups.optional} expandedId={expanded} onToggle={toggle} renderBody={renderBody} />
        </View>

        {!cloud && status.isAdmin ? <TelemetryPanel /> : null}
      </View>
    </Page>
  )
}
