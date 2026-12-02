import type React from "react"
import { useState } from "react"
import { useMarkShownConversationRead } from "../../hooks/chat/useMarkShownConversationRead"
import { useNeedsYouDocumentSignal } from "../../hooks/useNeedsYouDocumentSignal"
import { AboutTerosDialog } from "../legal/AboutTerosDialog"
import { Navbar } from "./Navbar"

type ShellProps = Omit<React.ComponentProps<typeof Navbar>, "onAbout">

/**
 * The navbar shell of the workspace layout: renders the (one) Navbar and keeps
 * the About Teros dialog here so it outlives the account menu that opens it
 * (LGL-REQ-4).
 * @spec CHAN-REQ-5
 * @spec ATTN-REQ-4
 */
export function NavbarShell(props: ShellProps) {
  // The conversation of the focused window is read on the server (CHAN-REQ-5).
  useMarkShownConversationRead()
  // The browser tab says how many conversations wait for you (ATTN-REQ-4).
  useNeedsYouDocumentSignal()
  const [aboutOpen, setAboutOpen] = useState(false)
  const onAbout = () => setAboutOpen(true)
  return (
    <>
      <Navbar {...props} onAbout={onAbout} />
      <AboutTerosDialog open={aboutOpen} onOpenChange={setAboutOpen} />
    </>
  )
}
