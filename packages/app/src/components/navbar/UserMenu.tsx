/**
 * UserMenu — the person's menu at the bottom of the rail: account entries for
 * everyone, the Administration group for admin/super (NAV-REQ-13). It replaces
 * the Account and Admin sections of the previous navbar.
 *
 * @spec NAV-REQ-13
 */
import type React from "react"
import { Modal, Pressable, ScrollView, Text, View } from "react-native"
import { useTranslation } from "react-i18next"
import { type CloudAdminNavType, type CloudNavEntry, useCloudAdminNavEntries } from "../../cloud/NavExtras"
import type { InterfaceMode } from "../../store/focusShell"
import { useUiPreferencesStore } from "../../store/uiPreferencesStore"
import { useColors } from "../mca/primitives/useColors"
import { fx } from "../../styles/fx"
import { CountPill, Dot, Ph } from "../ui/ds"
import { EXPANDED_WIDTH, useNavbarStyles } from "./primitives"
import { type AdminNavType, visibleAdminNavTypes } from "../navbar/adminNavTypes"
import { useWindowViewer } from "../../hooks/useWindowViewer"
import { pendingSetupCount, useSetupStore } from "../../store/setupStore"
import { useAgentAppsUnseen } from "../../store/agentAppsSeenStore"

export interface UserMenuProps {
  /** Distance from the bottom of the viewport (web) / of the sidebar. */
  bottom: number
  collapsed?: boolean
  isAdmin: boolean
  onClose: () => void
  onOpen: (type: string, props?: Record<string, any>) => void
  onWhatsNew?: () => void
  /** Opens About Teros (LGL-REQ-4). */
  onAbout?: () => void
  onLogout?: () => void
  /** The mode on screen: the entry goes to the other one (FOCUS-REQ-3). */
  mode?: InterfaceMode
  onMode?: (next: InterfaceMode) => void
}

/** @spec NAV-REQ-13 */
export function UserMenu(p: UserMenuProps) {
  const { t } = useTranslation()
  const c = useColors()
  const styles = useNavbarStyles()
  const pendingSetup = useSetupStore((s) => pendingSetupCount(s.status))
  const agentAppsUnseen = useAgentAppsUnseen()
  const theme = useUiPreferencesStore((s) => s.theme)
  const toggleTheme = useUiPreferencesStore((s) => s.toggleTheme)
  const cloudAdminNavEntries = useCloudAdminNavEntries()
  const windowViewer = useWindowViewer()

  const Item = ({
    icon,
    label,
    onPress,
    meta,
    trailing,
    testID,
  }: {
    icon: string
    label: string
    onPress: () => void
    meta?: string
    trailing?: React.ReactNode
    testID?: string
  }) => (
    <Pressable
      testID={testID}
      style={({ hovered, pressed }: any) => [styles.menuItem, (hovered || pressed) && styles.menuItemHover]}
      onPress={() => {
        onPress()
        p.onClose()
      }}
    >
      <Ph name={icon} size={14} color={c.text3} />
      <Text style={styles.menuItemText} numberOfLines={1}>
        {label}
      </Text>
      {meta ? <Text style={styles.menuItemMeta}>{meta}</Text> : null}
      {trailing ? <View style={{ width: 28, alignItems: "center", justifyContent: "center" }}>{trailing}</View> : null}
    </Pressable>
  )

  const cloudAdminItems = Object.fromEntries(
    Object.entries(cloudAdminNavEntries as Record<string, CloudNavEntry>).map(([type, entry]) => [
      type,
      <Item
        key={type}
        icon={entry.icon}
        label={entry.label}
        onPress={() => p.onOpen(type)}
        trailing={entry.count !== undefined ? <CountPill n={entry.count} /> : undefined}
        testID={entry.testID}
      />,
    ]),
  ) as Record<CloudAdminNavType, React.ReactNode>

  const adminItems: Record<AdminNavType, React.ReactNode> = {
    setup: (
      <Item
        key="setup"
        icon="wrench"
        label={t("nav.setup")}
        onPress={() => p.onOpen("setup")}
        trailing={pendingSetup > 0 ? <CountPill n={pendingSetup} /> : undefined}
      />
    ),
    "agent-cores": <Item key="agent-cores" icon="cpu" label={t("nav.agentCores")} onPress={() => p.onOpen("agent-cores")} />,
    mcas: (
      <Item
        key="mcas"
        icon="package"
        label={t("nav.mcas")}
        onPress={() => p.onOpen("mcas")}
        trailing={agentAppsUnseen ? <View testID="user-menu-mcas-unseen"><Dot color={c.accent} /></View> : undefined}
      />
    ),
    users: <Item key="users" icon="users-three" label={t("nav.users")} onPress={() => p.onOpen("users")} testID="user-menu-users" />,
    monitoring: <Item key="monitoring" icon="gauge" label={t("nav.monitoring")} onPress={() => p.onOpen("monitoring")} />,
    "latitude-signals": <Item key="latitude-signals" icon="lightning" label={t("nav.latitudeSignals")} onPress={() => p.onOpen("latitude-signals")} />,
    "feature-flags": <Item key="feature-flags" icon="flag" label={t("nav.featureFlags")} onPress={() => p.onOpen("feature-flags")} />,
    "teros-provider": <Item key="teros-provider" icon="cpu" label={t("nav.terosProvider")} onPress={() => p.onOpen("teros-provider")} testID="user-menu-teros-provider" />,
    ...cloudAdminItems,
  }

  return (
    <Modal visible transparent animationType="none" onRequestClose={p.onClose}>
      <Pressable style={[styles.menuBackdrop, { position: "absolute" }]} onPress={p.onClose} testID="user-menu-backdrop" />
      <View
        {...fx("menu")}
        testID="user-menu"
        style={[
          styles.menu,
          { position: "absolute", top: "auto" as any, bottom: p.bottom, left: p.collapsed ? 72 : 12, width: EXPANDED_WIDTH - 24 },
        ]}
      >
        <ScrollView style={{ maxHeight: 440 }} showsVerticalScrollIndicator={false} nestedScrollEnabled>
          <Item icon="user-circle" label={t("nav.profile")} onPress={() => p.onOpen("profile", { onLogout: p.onLogout })} testID="user-menu-profile" />
          <Item icon="cloud" label={t("nav.providers")} onPress={() => p.onOpen("providers")} />
          {/* WNEW-REQ-1: absent while whats-new.enabled is off */}
          {p.onWhatsNew && <Item icon="sparkle" label={t("nav.whatsNew")} onPress={p.onWhatsNew} />}
          {/* LGL-REQ-4 */}
          {p.onAbout && <Item icon="info" label={t("legal.aboutTeros")} onPress={p.onAbout} testID="user-menu-about" />}
          <Item
            icon={theme === "dark" ? "sun" : "moon"}
            label={t("nav.theme")}
            meta={theme === "dark" ? t("nav.themeDark") : t("nav.themeLight")}
            onPress={toggleTheme}
          />
          {/* FOCUS-REQ-3 */}
          {p.onMode && (
            <Item
              icon={p.mode === "focus" ? "squares-four" : "frame-corners"}
              label={t(p.mode === "focus" ? "focus.mode.advanced" : "focus.mode.focus")}
              onPress={() => p.onMode?.(p.mode === "focus" ? "advanced" : "focus")}
              testID="user-menu-mode"
            />
          )}
          {p.isAdmin ? (
            <>
              <View style={styles.menuHr} />
              <Text style={[styles.menuItemMeta, { paddingHorizontal: 10, paddingVertical: 4 }]}>
                {t("nav.administration").toUpperCase()}
              </Text>
              {visibleAdminNavTypes(windowViewer).map((type) => adminItems[type])}
            </>
          ) : null}
          {p.onLogout ? (
            <>
              <View style={styles.menuHr} />
              <Item icon="sign-out" label={t("nav.signOut")} onPress={() => p.onLogout?.()} testID="user-menu-signout" />
            </>
          ) : null}
        </ScrollView>
      </View>
    </Modal>
  )
}
