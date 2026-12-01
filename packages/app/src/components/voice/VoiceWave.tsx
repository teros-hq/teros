/** VoiceWave (native) — a still line; the breathing three-stroke wave is web-only (VoiceWave.web.tsx). */
import { View } from "react-native"

export function VoiceWave(_props: { level: number; live?: boolean }) {
  return (
    <View
      style={{ flex: 1, height: 2, borderRadius: 1, backgroundColor: "rgba(255,255,255,0.7)" }}
    />
  )
}
