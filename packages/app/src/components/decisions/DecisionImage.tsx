/**
 * A picture of a decision: an https address, or a file of the workspace, which
 * the server gives only to whoever may open it (DECI-REQ-12).
 */
import { useEffect, useState } from "react"
import {
  Image,
  type ImageSourcePropType,
  type ImageStyle,
  Platform,
  View,
  type ViewStyle,
} from "react-native"
import { backendUrl } from "../../config/runtime"
import { getTerosClient } from "../../services/terosClientSingleton"
import { useColors } from "../mca/primitives/useColors"
import { Ph } from "../ui/ds"

function fileRequest(path: string, workspaceId: string) {
  const query = new URLSearchParams({ path, workspaceId })
  const token = getTerosClient().getSessionToken()
  return {
    url: `${backendUrl()}/api/files?${query}`,
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  }
}

/** On web a file needs the session, which an `<img>` cannot send: it is read first. */
function useSource(image: string, workspaceId: string) {
  const [source, setSource] = useState<ImageSourcePropType | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
    if (image.startsWith("https://")) {
      setSource({ uri: image })
      return
    }
    const { url, headers } = fileRequest(image, workspaceId)
    if (Platform.OS !== "web") {
      setSource({ uri: url, headers })
      return
    }
    let gone = false
    let objectUrl: string | null = null
    fetch(url, { credentials: "include", headers })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.blob()
      })
      .then((blob) => {
        if (gone) return
        objectUrl = URL.createObjectURL(blob)
        setSource({ uri: objectUrl })
      })
      .catch((e) => {
        console.error("[decisions] could not load the picture", image, e)
        if (!gone) setFailed(true)
      })
    return () => {
      gone = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [image, workspaceId])
  return { source, failed, fail: () => setFailed(true) }
}

/** @spec DECI-REQ-11, DECI-REQ-12 */
export function DecisionImage({
  image,
  workspaceId,
  label,
  style,
}: {
  image: string
  workspaceId: string
  label: string
  style: ImageStyle & ViewStyle
}) {
  const c = useColors()
  const { source, failed, fail } = useSource(image, workspaceId)
  if (!source || failed) {
    return (
      <View
        accessibilityLabel={label}
        style={[
          style,
          {
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 12,
            backgroundColor: c.nest,
          },
        ]}
      >
        {failed ? <Ph name="image-broken" size={22} color={c.text3} /> : null}
      </View>
    )
  }
  return (
    <Image
      source={source}
      accessibilityLabel={label}
      resizeMode="contain"
      onError={fail}
      style={[style, { borderRadius: 12 }]}
    />
  )
}
