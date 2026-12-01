import type React from "react"
import { useState } from "react"
import { useMarkShownConversationRead } from "../../hooks/chat/useMarkShownConversationRead"
import { useFeatureFlag } from "../../hooks/useFeatureFlag"
import { useNeedsYouDocumentSignal } from "../../hooks/useNeedsYouDocumentSignal"
import { AboutTerosDialog } from "../legal/AboutTerosDialog"
import { Navbar } from "../Navbar"
import { NavbarV2 } from "./NavbarV2"

type ShellProps = Omit<React.ComponentProps<typeof Navbar>, "onAbout">

/**
 * Flag switch: `navbar_v2` off (default) → current Navbar untouched; on → NavbarV2.
 * Both account menus open About Teros (LGL-REQ-4), which lives here so it outlives the menu.
 * @spec CHAN-REQ-5
 * @spec ATTN-REQ-4
 */
export function NavbarShell(props: ShellProps) {
  const v2 = useFeatureFlag<boolean>("navbar_v2")
  // The conversation of the focused window is read on the server (CHAN-REQ-5),
  // with either navbar.
  useMarkShownConversationRead()
  // The browser tab says how many conversations wait for you (ATTN-REQ-4).
  useNeedsYouDocumentSignal()
  const [aboutOpen, setAboutOpen] = useState(false)
  const onAbout = () => setAboutOpen(true)
  return (
    <>
      {v2 === true ? (
        <NavbarV2 {...props} onAbout={onAbout} />
      ) : (
        <Navbar {...props} onAbout={onAbout} />
      )}
      <AboutTerosDialog open={aboutOpen} onOpenChange={setAboutOpen} />
    </>
  )
}
