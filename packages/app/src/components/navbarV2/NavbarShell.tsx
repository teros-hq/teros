import React, { useState } from "react"
import { useFeatureFlag } from "../../hooks/useFeatureFlag"
import { AboutTerosDialog } from "../legal/AboutTerosDialog"
import { Navbar } from "../Navbar"
import { NavbarV2 } from "./NavbarV2"

type ShellProps = Omit<React.ComponentProps<typeof Navbar>, "onAbout">

/**
 * Flag switch: `navbar_v2` off (default) → current Navbar untouched; on → NavbarV2.
 * Both account menus open About Teros (LGL-REQ-4), which lives here so it outlives the menu.
 */
export function NavbarShell(props: ShellProps) {
  const v2 = useFeatureFlag<boolean>("navbar_v2")
  const [aboutOpen, setAboutOpen] = useState(false)
  const onAbout = () => setAboutOpen(true)
  return (
    <>
      {v2 === true ? <NavbarV2 {...props} onAbout={onAbout} /> : <Navbar {...props} onAbout={onAbout} />}
      <AboutTerosDialog open={aboutOpen} onOpenChange={setAboutOpen} />
    </>
  )
}
