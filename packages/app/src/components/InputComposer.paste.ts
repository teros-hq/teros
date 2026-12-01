/**
 * Pure image paste logic of the composer, extracted from
 * InputComposer.web so it can be tested without mounting the UI graph
 * (same pattern as InputComposer.dnd).
 *
 * When the user pastes (Cmd+V / Ctrl+V) and the clipboard contains images
 * (screenshots, images copied from a browser, etc.), it
 * extracts them as File[] and hands them to the existing attachments pipeline
 * (fileUpload.addFiles()) — just like the file picker or drag-and-drop.
 *
 * It only intercepts the paste when there are images; if the clipboard has text
 * (or is empty), the event follows its normal course so as not to break text
 * paste in the input.
 */

/** Image MIME types we accept from the clipboard. */
const PASTEABLE_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/svg+xml",
])

/**
 * Extracts the image Files from a ClipboardEvent.
 * Returns null if there are no images (the paste follows its normal course).
 */
export function extractPastedImages(
  e: Pick<ClipboardEvent, "clipboardData">,
): File[] | null {
  const dt = e.clipboardData
  if (!dt) return null

  const files: File[] = []

  // ClipboardEvent.items is the modern API; each item may be a File.
  for (const item of Array.from(dt.items)) {
    if (item.kind !== "file") continue
    if (!PASTEABLE_IMAGE_TYPES.has(item.type)) continue

    const file = item.getAsFile()
    if (file) files.push(file)
  }

  // Fallback: some browsers expose the files directly on .files
  // without populating .items (Safari in some cases).
  if (files.length === 0 && dt.files.length > 0) {
    for (const file of Array.from(dt.files)) {
      if (PASTEABLE_IMAGE_TYPES.has(file.type)) {
        files.push(file)
      }
    }
  }

  return files.length > 0 ? files : null
}

/**
 * Generates a descriptive name for a file pasted from the clipboard.
 * Screenshots arrive as "image.png" with no useful name;
 * we give them a timestamped name so they are identifiable.
 */
export function namePastedFile(file: File, index: number): File {
  const ext = file.type.split("/")[1]?.replace("svg+xml", "svg") || "png"
  const now = new Date()
  const ts = now.toISOString().slice(11, 19).replace(/:/g, "") // HHmmss
  const name = `screenshot-${ts}${index > 0 ? `-${index + 1}` : ""}.${ext}`

  // File is immutable in its name; we create a copy with the new name.
  return new File([file], name, { type: file.type })
}

export interface PasteCallbacks {
  /** true when pastes are not accepted (composer disabled or recording audio). */
  isPasteDisabled: () => boolean
  /** Receives the pasted images (already renamed). */
  onFiles: (files: File[]) => void
}

/**
 * Paste handler for the composer. If the clipboard brings images, it
 * extracts them, renames them with a timestamp, and hands them to the
 * attachments pipeline. If there are no images, the event follows its course (text paste).
 */
export function createPasteHandler(cb: PasteCallbacks) {
  return (e: ClipboardEvent) => {
    if (cb.isPasteDisabled()) return

    const images = extractPastedImages(e)
    if (!images) return

    // There are images → we intercept the paste so that it is not inserted
    // as input content (it would be raw base64 or nothing).
    e.preventDefault()
    cb.onFiles(images.map((f, i) => namePastedFile(f, i)))
  }
}
