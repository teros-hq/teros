/** Select (native) — a pill that opens its options over the screen. */
import { useState } from "react"
import { Modal, Pressable, ScrollView, View } from "react-native"
import { useColors } from "../../mca/primitives/useColors"
import { SelectField } from "./Field"
import { Ph } from "./Icon"
import { grouped, type SelectProps } from "./Select.types"
import { T } from "./Text"

export function Select({ label, value, options, onChange, disabled, style, testID }: SelectProps) {
  const c = useColors()
  const [open, setOpen] = useState(false)
  return (
    <>
      <SelectField
        testID={testID}
        label={options.find((o) => o.value === value)?.label ?? label}
        onPress={() => setOpen(true)}
        disabled={disabled}
        style={style}
      />
      <Modal transparent visible={open} animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable
          onPress={() => setOpen(false)}
          style={{ flex: 1, justifyContent: "flex-end", padding: 16, backgroundColor: c.scrim }}
        >
          <View style={{ borderRadius: 24, maxHeight: "70%", backgroundColor: c.bgStep }}>
            <ScrollView contentContainerStyle={{ padding: 12 }}>
              {grouped(options).map(([group, list]) => (
                <View key={group ?? ""}>
                  {group ? (
                    <T step="sm" tone="text3" style={{ padding: 12 }}>
                      {group}
                    </T>
                  ) : null}
                  {list.map((o) => (
                    <Pressable
                      key={o.value}
                      accessibilityRole="menuitem"
                      onPress={() => {
                        setOpen(false)
                        onChange(o.value)
                      }}
                      style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 12 }}
                    >
                      <T step="base" style={{ flex: 1 }}>
                        {o.label}
                      </T>
                      {o.value === value ? <Ph name="check" size={16} color={c.accent} /> : null}
                    </Pressable>
                  ))}
                </View>
              ))}
            </ScrollView>
          </View>
        </Pressable>
      </Modal>
    </>
  )
}
