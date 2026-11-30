export type SettingKind = "system" | "mca"

export interface InstallSettingsSource {
  get(kind: SettingKind, name: string): Record<string, any> | undefined
}

let source: InstallSettingsSource | null = null

export function setInstallSettingsSource(next: InstallSettingsSource | null): void {
  source = next
}

export function installSetting(kind: SettingKind, name: string): Record<string, any> | undefined {
  return source?.get(kind, name)
}
