import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { Btn, EmptyState } from "../../components/ui/ds"
import { type CreateFailure, createFailureReason } from "./createFailure"

interface Props {
  failure: CreateFailure
  onRetry: () => void
  onSessions: () => void
}

export function TerminalCreateFailed({ failure, onRetry, onSessions }: Props) {
  const { t } = useTranslation()
  return (
    <View testID="terminal-create-failed">
      <EmptyState
        icon="warning"
        title={t("terminal.window.failedTitle", { defaultValue: "This terminal did not open" })}
        text={createFailureReason(failure, t)}
        action={
          <View
            style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8 }}
          >
            <Btn
              variant="primary"
              icon="arrow-clockwise"
              onPress={onRetry}
              testID="terminal-failed-retry"
            >
              {t("terminal.window.failedRetry", { defaultValue: "Try again" })}
            </Btn>
            <Btn icon="list" onPress={onSessions} testID="terminal-failed-sessions">
              {t("terminal.window.sessions", { defaultValue: "Sessions" })}
            </Btn>
          </View>
        }
      />
    </View>
  )
}
