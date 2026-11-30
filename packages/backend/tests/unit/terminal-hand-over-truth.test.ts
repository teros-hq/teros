import { describe, expect, it } from "bun:test"
import { handOverStillShown } from "../../src/services/terminal/hand-over"

const step = {
  kind: "outside" as const,
  prompt: "! First copy your one-time code: 6BEB-5D60",
  links: ["https://github.com/login/device"],
  codes: ["6BEB-5D60"],
}

const polling = [
  "root@x:/workspace# gh auth login --hostname github.com --git-protocol https --web",
  "? Authenticate Git with your GitHub credentials? Yes",
  "",
  "! First copy your one-time code: 6BEB-5D60",
  "Press Enter to open https://github.com/login/device in your browser...",
  "! Failed opening a web browser at https://github.com/login/device",
  "  exec: \"xdg-open,x-www-browser,www-browser,wslview\": executable file not found in $PATH",
  "  Please try entering the URL in your browser manually",
  "",
]

describe("is the person's step still on the screen", () => {
  it("[TOM-AC-19] yes while the program waits with the step at the bottom of the screen", () => {
    expect(handOverStillShown(polling, step)).toBe(true)
  })

  it("[TOM-AC-19] no once the program has moved on and the step scrolled away from the bottom", () => {
    const after = [...polling, ...Array.from({ length: 14 }, (_, i) => `building module ${i}`), "root@x:/workspace# "]
    expect(handOverStillShown(after, step)).toBe(false)
  })

  it("[TOM-AC-19] no when the screen was cleared or shows something else", () => {
    expect(handOverStillShown(["root@x:/workspace# clear", "root@x:/workspace# "], step)).toBe(false)
  })

  it("[TOM-AC-19] a step with only a wrapped link, or only its prompt, is found the same way", () => {
    const link = "https://claude.com/cai/oauth/authorize?code=true&client_id=abc&response_type=code&state=xyz"
    const wrapped = ["  Browser didn't open? Use the url below to sign in", link.slice(0, 40), link.slice(40), "  Paste code here if prompted >"]
    expect(handOverStillShown(wrapped, { kind: "outside", prompt: "Browser didn't open?", links: [link], codes: [] }, 40)).toBe(true)
    expect(handOverStillShown(["Enter passphrase (empty for no passphrase): "], { kind: "secret", prompt: "Enter passphrase (empty for no passphrase):", links: [], codes: [] })).toBe(true)
    expect(handOverStillShown(["Your identification has been saved in /root/.ssh/id_demo", "root@x:~# "], { kind: "secret", prompt: "Enter passphrase (empty for no passphrase):", links: [], codes: [] })).toBe(false)
  })
})
