import { isCloudEdition } from "@teros/shared"

const CLOUD_APP_URL = "https://os.teros.ai"

export function pointCloudLinksAtThisInstall(
  html: string,
  appUrl: string | undefined = process.env.APP_URL,
  cloud: boolean = isCloudEdition(),
): string {
  if (cloud || !appUrl?.trim()) return html
  let origin: string
  try {
    origin = new URL(appUrl.trim()).origin
  } catch {
    return html
  }
  return html.split(CLOUD_APP_URL).join(origin)
}
