import React from "react"
import type { StyleProp, ViewStyle } from "react-native"
import { useTranslation } from "react-i18next"
import { useEdition } from "../../config/edition"
import { Field, OptionRow } from "../ui/ds"

export const MODEL_SEARCH_AFTER = 8

export interface ModelOptionModel {
  modelId: string
  modelString: string
  name?: string
  gone?: boolean
}

export function matchesModelQuery(model: ModelOptionModel, query: string): boolean {
  const q = query.trim().toLowerCase()
  return !q || `${model.name ?? ""} ${model.modelString}`.toLowerCase().includes(q)
}

export function modelOptionTitle(model: ModelOptionModel, discovered: boolean, catalogTitle: string): string {
  return discovered ? model.modelString : catalogTitle
}

export function ModelSearchField({
  count,
  value,
  onChangeText,
  testID,
  containerStyle,
}: {
  count: number
  value: string
  onChangeText: (value: string) => void
  testID?: string
  containerStyle?: StyleProp<ViewStyle>
}) {
  const { t } = useTranslation()
  const selfHosted = useEdition() === "self-hosted"
  if (!selfHosted || count <= MODEL_SEARCH_AFTER) return null
  return (
    <Field
      icon="magnifying-glass"
      value={value}
      onChangeText={onChangeText}
      placeholder={t("onboarding.endpointModels.search", { count })}
      autoCapitalize="none"
      containerStyle={containerStyle}
      testID={testID}
    />
  )
}

export function ModelOptionRow({
  model,
  discovered,
  catalogTitle,
  catalogSub,
  discoveredSub,
  ...row
}: Omit<React.ComponentProps<typeof OptionRow>, "title" | "sub"> & {
  model: ModelOptionModel
  discovered: boolean
  catalogTitle: string
  catalogSub?: string
  discoveredSub?: string
}) {
  const { t } = useTranslation()
  return (
    <OptionRow
      {...row}
      title={modelOptionTitle(model, discovered, catalogTitle)}
      sub={model.gone ? t("onboarding.endpointModels.gone") : discovered ? discoveredSub : catalogSub}
    />
  )
}
