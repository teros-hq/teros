import { describe, expect, it } from "vitest"
import { oneRowPerApp } from "../../src/windows/AppsWindow/oneRowPerApp"

describe("Apps list: one row per moved app (AASTN-REQ-18/20)", () => {
  it("hides the parked MCA row and gives its replacement the MCA's icon and category", () => {
    const rows = oneRowPerApp([
      { mcaId: "app.teros.automate", name: "automate", category: "other" },
      { mcaId: "mca.teros.automate", name: "automate-moved", icon: "automate.svg", category: "productivity" },
      { mcaId: "mca.teros.filesystem", name: "filesystem-moved-3", icon: "fs.svg", category: "development" },
      { mcaId: "app.teros.filesystem", name: "filesystem" },
      { mcaId: "mca.context7", name: "context7", category: "development" },
    ])
    expect(rows).toEqual([
      { mcaId: "app.teros.automate", name: "automate", icon: "automate.svg", category: "productivity" },
      { mcaId: "app.teros.filesystem", name: "filesystem", icon: "fs.svg", category: "development" },
      { mcaId: "mca.context7", name: "context7", category: "development" },
    ])
  })

  it("keeps a parked row with no live replacement, and every app when nothing is moved", () => {
    const apps = [
      { mcaId: "mca.teros.bash", name: "bash-moved" },
      { mcaId: "mca.github", name: "github" },
      { mcaId: "mca.github", name: "github-work" },
    ]
    expect(oneRowPerApp(apps)).toEqual(apps)
  })
})
