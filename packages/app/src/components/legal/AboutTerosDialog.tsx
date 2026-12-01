/**
 * About Teros — the app's Appropriate Legal Notices (GNU AGPL v3, Section 0 and 5(d)), with the
 * "Based on Teros" attribution that NOTICE.md (term 1) requires every product built on Teros to keep.
 * Opened from the sign-in footer and from the account menu (LGL-REQ-4).
 *
 * Legal texts come from config/legal.ts (LGL-REQ-5); the attribution and the copyright line are
 * never translated (LGL-REQ-3).
 */
import React from "react"
import { Linking, Platform, Pressable, View } from "react-native"
import { Trans, useTranslation } from "react-i18next"
import { Dialog } from "tamagui"
import {
  LICENSE_URL,
  NOTICE_URL,
  SOURCE_REPOSITORY_URL,
  TEROS_ATTRIBUTION,
  TEROS_COPYRIGHT,
  TEROS_URL,
} from "../../config/legal"
import { useColors } from "../mca/primitives/useColors"
import { TerosLogo } from "../TerosLogo"
import { IconBtn, Ph, T } from "../ui/ds"

export interface AboutTerosDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** The attribution with its URL as a link; the text itself stays verbatim. */
function Attribution() {
  const [before] = TEROS_ATTRIBUTION.split(TEROS_URL)
  return (
    <T step="sm" tone="text2" testID="about-attribution">
      {before}
      <T step="sm" tone="accent" onPress={() => Linking.openURL(TEROS_URL)} accessibilityRole="link">
        {TEROS_URL}
      </T>
    </T>
  )
}

/** @spec LGL-REQ-3 @spec LGL-REQ-5 */
export function AboutTerosContent() {
  const { t } = useTranslation()
  const c = useColors()
  const link = (url: string) => (
    <T step="sm" tone="accent" onPress={() => Linking.openURL(url)} accessibilityRole="link" />
  )
  return (
    <View style={{ gap: 22 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
        <View
          style={{
            width: 52,
            height: 52,
            borderRadius: 14,
            backgroundColor: c.bgStep,
            borderWidth: 1,
            borderColor: c.border,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <TerosLogo size={34} animated={false} />
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <T step="xl">Teros</T>
          <Attribution />
        </View>
      </View>

      <View
        style={{
          gap: 10,
          backgroundColor: c.bgStep,
          borderWidth: 1,
          borderColor: c.border,
          borderRadius: 14,
          paddingVertical: 16,
          paddingHorizontal: 18,
        }}
      >
        <T step="sm" testID="about-copyright">
          {TEROS_COPYRIGHT}
        </T>
        <T step="sm" tone="text2" testID="about-license">
          <Trans i18nKey="legal.license" components={{ 1: link(LICENSE_URL), 2: link(NOTICE_URL) }} />
        </T>
        <T step="sm" tone="text2" testID="about-warranty">
          {t("legal.noWarranty")}
        </T>
      </View>

      <Pressable
        testID="about-source-code"
        accessibilityRole="link"
        onPress={() => Linking.openURL(SOURCE_REPOSITORY_URL)}
        style={({ hovered }: any) => ({
          alignSelf: "flex-start",
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          height: 40,
          paddingHorizontal: 16,
          borderRadius: 12,
          backgroundColor: hovered ? c.navActive : c.tile,
        })}
      >
        <Ph name="code" size={16} color={c.accent} />
        <T step="sm" tone="accent">
          {t("legal.sourceCode")}
        </T>
      </Pressable>
    </View>
  )
}

/** @spec LGL-REQ-3 @spec LGL-REQ-4 */
export function AboutTerosDialog({ open, onOpenChange }: AboutTerosDialogProps) {
  const { t } = useTranslation()
  const c = useColors()
  return (
    <Dialog modal open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          key="overlay"
          animation="card"
          backgroundColor={c.bgFrame}
          opacity={0.6}
          enterStyle={{ opacity: 0 }}
          exitStyle={{ opacity: 0 }}
        />
        <Dialog.Content
          key="content"
          testID="about-teros"
          animation="card"
          enterStyle={{ opacity: 0, scale: 0.96 }}
          exitStyle={{ opacity: 0, scale: 0.96 }}
          width={520}
          maxWidth="92%"
          padding={0}
          borderWidth={1}
          borderColor={c.border}
          borderRadius={20}
          overflow="hidden"
          backgroundColor={c.bgSheet}
          style={Platform.OS === "web" ? ({ boxShadow: c.lift } as any) : undefined}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              height: 44,
              paddingHorizontal: 16,
              borderBottomWidth: 1,
              borderBottomColor: c.border,
            }}
          >
            <Ph name="info" size={16} color={c.text2} />
            <Dialog.Title asChild>
              <T step="12" tone="text2" style={{ flex: 1 }}>
                {t("legal.aboutTeros")}
              </T>
            </Dialog.Title>
            <Dialog.Close asChild>
              <IconBtn icon="x" plain sm accessibilityLabel={t("common.close")} onPress={() => onOpenChange(false)} />
            </Dialog.Close>
          </View>
          <View style={{ paddingHorizontal: 28, paddingTop: 28, paddingBottom: 24 }}>
            <AboutTerosContent />
          </View>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog>
  )
}
