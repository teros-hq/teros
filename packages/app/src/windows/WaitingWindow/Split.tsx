/**
 * The list on the left and what is chosen on the right; on a narrow window one
 * at a time, with a way back (WAIT-REQ-3). "Pending" and "Decided" use it.
 */
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { ScrollView, View } from "react-native"
import { Btn, T } from "../../components/ui/ds"

/** Below this the list and the card do not fit side by side. */
export const NARROW = 760

export function Split({
  narrow,
  open,
  onBack,
  list,
  detail,
}: {
  narrow: boolean
  /** On a narrow window: the detail is on screen instead of the list. */
  open: boolean
  onBack: () => void
  list: ReactNode
  detail: ReactNode
}) {
  const { t } = useTranslation()
  const side = narrow ? 16 : 24
  const column = { paddingBottom: 32 }
  return (
    <View style={{ flex: 1, minHeight: 0, flexDirection: "row", paddingHorizontal: side, gap: 28 }}>
      {narrow && open ? null : (
        <ScrollView
          testID="waiting-list"
          style={narrow ? { flex: 1 } : { width: "36%", minWidth: 280, maxWidth: 380, flexGrow: 0 }}
          contentContainerStyle={column}
        >
          <View style={{ gap: 12 }}>{list}</View>
        </ScrollView>
      )}
      {narrow && !open ? null : (
        <ScrollView
          testID="waiting-detail"
          style={{ flex: 1, minWidth: 0 }}
          contentContainerStyle={column}
        >
          <View style={{ gap: 14, maxWidth: 600, width: "100%" }}>
            {narrow ? (
              <Btn
                testID="waiting-back"
                variant="ghost"
                icon="arrow-left"
                onPress={onBack}
                style={{ alignSelf: "flex-start", marginLeft: -12 }}
              >
                {t("waiting.backToList")}
              </Btn>
            ) : null}
            {detail}
          </View>
        </ScrollView>
      )}
    </View>
  )
}

/** One thing in the middle of the window: nothing to show, or it could not be read. */
export function Alone({
  title,
  text,
  children,
}: {
  title: string
  text?: string
  children?: ReactNode
}) {
  return (
    <View
      testID="waiting-alone"
      style={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        padding: 24,
        paddingBottom: 120,
      }}
    >
      <T step="xl" center accessibilityRole="header">
        {title}
      </T>
      {text ? (
        <T step="base" tone="text2" center>
          {text}
        </T>
      ) : null}
      {children}
    </View>
  )
}
