import { useState } from "react"
import { View, type ViewStyle } from "react-native"
import i18n from "i18next"
import { useColors } from "../mca/primitives/useColors"
import { Btn, Field, FieldHelp, FieldLabel, IconBtn, Ph, T } from "../ui/ds"

export interface CredentialField {
  name: string
  label?: string
  type: "text" | "password"
  required: boolean
  placeholder?: string
  hint?: string
  value?: string
  isSet?: boolean
}

export interface CredentialInputProps {
  field: CredentialField
  onChange: (value: string) => void
  testID?: string
  style?: ViewStyle
}

export function CredentialInput({ field, onChange, testID, style }: CredentialInputProps) {
  const c = useColors()
  const alreadySet = !!(field.isSet && !field.value)
  const [editing, setEditing] = useState(!alreadySet)
  const [showValue, setShowValue] = useState(false)
  const [localValue, setLocalValue] = useState(field.value || "")

  const isPassword = field.type === "password"
  const displayLabel = field.label || field.name
  const isConfigured = alreadySet || !!localValue

  const handleChange = (text: string) => {
    setLocalValue(text)
    onChange(text)
  }

  return (
    <View style={[{ marginBottom: 16 }, style]}>
      <FieldLabel
        required={field.required && !isConfigured}
        right={
          !field.required ? (
            <T step="codenote" tone="text3">
              {i18n.t("apps.auth.optional")}
            </T>
          ) : !isConfigured ? (
            <T step="codenote" tone="danger">
              {i18n.t("apps.auth.required")}
            </T>
          ) : null
        }
      >
        {displayLabel}
      </FieldLabel>

      {isConfigured && !editing ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            height: 36,
            paddingLeft: 14,
            paddingRight: 6,
            backgroundColor: c.field,
            borderWidth: 1,
            borderColor: c.tint.g.bd,
            borderRadius: 10,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Ph name="check" size={13} color={c.tint.g.tx} />
            <T step="code" color={c.tint.g.tx}>
              {"•".repeat(16)}
            </T>
          </View>
          <Btn variant="ghost" size="sm" icon="pencil-simple" onPress={() => setEditing(true)}>
            {i18n.t("apps.auth.change")}
          </Btn>
        </View>
      ) : (
        <Field
          testID={testID}
          mono
          value={localValue}
          onChangeText={handleChange}
          placeholder={field.placeholder}
          secureTextEntry={isPassword && !showValue}
          autoFocus={alreadySet}
          containerStyle={{ paddingRight: 6 }}
          right={
            <View style={{ flexDirection: "row", gap: 2 }}>
              {isPassword ? (
                <IconBtn
                  icon={showValue ? "eye-slash" : "eye"}
                  plain
                  sm
                  onPress={() => setShowValue(!showValue)}
                />
              ) : null}
              {alreadySet ? (
                <IconBtn
                  icon="x"
                  plain
                  sm
                  onPress={() => {
                    setEditing(false)
                    setLocalValue("")
                    onChange("")
                  }}
                />
              ) : null}
            </View>
          }
        />
      )}

      {field.hint ? <FieldHelp>{field.hint}</FieldHelp> : null}
    </View>
  )
}
