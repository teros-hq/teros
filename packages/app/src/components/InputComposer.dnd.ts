/**
 * TER-661 — pure file drag-and-drop logic of the composer, extracted from
 * InputComposer.web so it can be tested without mounting the UI graph (same pattern
 * as InputComposer.audio). The native DOM listeners are wired in the
 * component; here lives the decision of what to do with each DragEvent.
 *
 * Why native HTML5 DnD + addEventListener and not React props: react-native-web
 * does not forward drag events reliably (the same reason the Kanban
 * hooks them by hand in windows/BoardWindow/KanbanColumn.tsx).
 */

/**
 * A drag brings external files only if `dataTransfer` announces the
 * "Files" type. Internal app drags (tiling tabs, Kanban cards)
 * use `text/plain` or other types and must NOT activate the composer overlay.
 */
export function dragHasFiles(e: Pick<DragEvent, "dataTransfer">): boolean {
  const dt = e.dataTransfer
  return !!dt && Array.from(dt.types).includes("Files")
}

export interface FileDropCallbacks {
  /** true when drops are not accepted (composer disabled or recording audio). */
  isDropDisabled: () => boolean
  /** Shows or hides the "suelta aquí" overlay. */
  setDragging: (dragging: boolean) => void
  /** Receives the dropped files (already validated downstream by useFileUpload). */
  onFiles: (files: FileList) => void
}

export interface FileDropHandlers {
  onDragEnter: (e: DragEvent) => void
  onDragOver: (e: DragEvent) => void
  onDragLeave: (e: DragEvent) => void
  onDrop: (e: DragEvent) => void
}

/**
 * Builds the four drag handlers. Keeps a private depth counter
 * because `dragenter`/`dragleave` also fire when crossing the composer's
 * children; counting entries and exits keeps the overlay from flickering.
 */
export function createFileDropHandlers(cb: FileDropCallbacks): FileDropHandlers {
  let depth = 0

  return {
    onDragEnter(e) {
      if (cb.isDropDisabled() || !dragHasFiles(e)) return
      e.preventDefault()
      depth += 1
      cb.setDragging(true)
    },
    onDragOver(e) {
      if (cb.isDropDisabled() || !dragHasFiles(e)) return
      // preventDefault on dragover is mandatory for 'drop' to fire.
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"
    },
    onDragLeave(e) {
      if (!dragHasFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) cb.setDragging(false)
    },
    onDrop(e) {
      // The overlay always closes, even if the drop is ignored by the guard.
      depth = 0
      cb.setDragging(false)
      if (cb.isDropDisabled() || !dragHasFiles(e)) return
      e.preventDefault()
      const files = e.dataTransfer?.files
      if (files && files.length > 0) cb.onFiles(files)
    },
  }
}
