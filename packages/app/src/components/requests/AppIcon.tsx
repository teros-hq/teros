import { useState } from "react"
import { Image, View } from "react-native"
import { backendUrl } from "../../config/runtime"
import { useColors } from "../mca/primitives/useColors"

/** The icon of an app on a white tile, like the one of a phone. @spec PREQ-REQ-6 */
export function AppIcon({ mcaId, size = 44 }: { mcaId: string; size?: number }) {
  const c = useColors()
  // Two apps of the catalog have no icon in color.
  const [file, setFile] = useState("icon-color.svg")
  const inside = size * 0.58
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size * 0.27,
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: "#fff",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <Image
        source={{ uri: `${backendUrl()}/static/mcas/${mcaId}/${file}` }}
        onError={() => setFile("icon.svg")}
        resizeMode="contain"
        accessible={false}
        style={{ width: inside, height: inside }}
      />
    </View>
  )
}
