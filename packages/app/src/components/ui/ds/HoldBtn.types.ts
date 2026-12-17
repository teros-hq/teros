import type { ViewStyle } from "react-native"

export interface HoldBtnProps {
  /** With its "Hold to …" already in it. */
  children: string
  /** Once, when it has been held to the end. */
  onHold: () => void
  /** Violet for what is sent, red for what destroys. */
  tone: "send" | "destroy"
  size?: "sm" | "md"
  disabled?: boolean
  style?: ViewStyle
  testID?: string
}

/** How long it is held. @spec WAIT-REQ-10 */
export const HOLD_MS = 1200
/** Let go before this, it was a click: the person did not know. */
export const TAP_MS = 250
/** How long it explains itself after a click. */
export const HINT_MS = 2200
/** If the answer could not be saved, the button is there again. */
export const REST_MS = 1500

/** "Hold to …" with the words of the answer, which start in capitals on a plain button. */
export function holdLabel(t: (key: string, values: { action: string }) => string, label: string) {
  const acronym = label.length > 1 && label[1] !== label[1].toLowerCase()
  const action = acronym ? label : label.charAt(0).toLocaleLowerCase() + label.slice(1)
  return t("hold.to", { action })
}
