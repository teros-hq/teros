import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  closedSessionLine,
  destroyRefusal,
  handOverText,
  humanStep,
  inputPrompt,
  keyFirst,
  keyFirstText,
  missingProgramHint,
  quietTurnText,
  waitingForInputText,
  noteHandOver,
  reportHandOver,
  runTool,
  screenLinks,
} from "../src/lib"

const CLAUDE_SCREEN = [
  "  Login",
  "",
  "  Browser didn't open? Use the url below to sign in (c to copy)",
  "",
  "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redir",
  "ect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=org%3Acreate_api_key+user%3Aprofile+user%3Ainf",
  "erence&state=8vd8SLMs6t9",
  "",
  "  Paste code here if prompted >",
]

describe("links on a screen", () => {
  it("[TOM-AC-17] a URL wrapped over several full rows comes back whole", () => {
    expect(screenLinks(CLAUDE_SCREEN, 120)).toEqual([
      "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=org%3Acreate_api_key+user%3Aprofile+user%3Ainference&state=8vd8SLMs6t9",
    ])
  })

  it("[TOM-AC-17] a link in a command typed at the shell prompt is not one to open", () => {
    const typed = "root@3226ea0a37f0:/workspace/bench/calc# export PATH=\"$HOME/.local/bin:$PATH\"; command -v claude >/dev/null || curl -fsS "
    const screen = [
      typed.padEnd(120, " ").slice(0, 120),
      "L https://claude.ai/install.sh | bash; claude -p --permission-mode acceptEdits \"$TEROS_AGENT_TASK\"",
      "Not logged in · Please run /login",
      "root@3226ea0a37f0:/workspace/bench/calc# ",
    ]
    expect(screenLinks(screen, 120)).toEqual([])
    expect(humanStep(screen, 120)).toBeNull()
    expect(screenLinks(["$ curl https://example.com/x", "see https://example.com/y"], 120)).toEqual(["https://example.com/y"])
  })

  it("[TOM-AC-17] short rows are not glued together", () => {
    expect(screenLinks(["see https://a.example/x", "and https://b.example/y"], 120)).toEqual([
      "https://a.example/x",
      "https://b.example/y",
    ])
  })
})

describe("where a person has to act, whatever the program", () => {
  it("[TOM-AC-17] a browser sign-in with a code to paste back is the person's step", () => {
    const step = humanStep(CLAUDE_SCREEN, 120)
    expect(step?.kind).toBe("outside")
    expect(step?.links[0]).toStartWith("https://claude.com/cai/oauth/authorize")
  })

  it("[TOM-AC-17] a page named without its scheme (\"open github.com/login/device\") is still the link to give", () => {
    const step = humanStep(
      [
        "root@x:/workspace# gh auth login --hostname GitHub.com --git-protocol https --web",
        "? Authenticate Git with your GitHub credentials? Yes",
        "",
        "! First copy your one-time code: 9381-774A",
        "Press Enter to open github.com/login/device in your browser...",
        "! Failed opening a web browser",
        "  Please try entering the URL in your browser manually",
      ],
      120,
    )
    expect(step?.links).toEqual(["https://github.com/login/device"])
    expect(step?.codes).toEqual(["9381-774A"])
  })

  it("[TOM-AC-17] a program still asking for a key (\"Press Enter to open…\") is not waiting for the person yet", () => {
    const screen = [
      "root@x:/workspace# gh auth login --hostname github.com --git-protocol https --web",
      "! First copy your one-time code: 9381-774A",
      "Press Enter to open https://github.com/login/device in your browser...",
    ]
    expect(humanStep(screen, 120)).toBeNull()
    expect(keyFirst(screen)).toBe("Press Enter to open https://github.com/login/device in your browser...")
    const text = keyFirstText(keyFirst(screen)!, "t_gh")
    expect(text).toContain("not waiting for the person yet")
    expect(text).toContain("terminal-send-key")
    expect(text).toMatch(/only once the screen shows it waiting/)
  })

  it("[TOM-AC-17] the hand-over promises the person only what the screen shows", () => {
    const text = handOverText({ kind: "outside", prompt: "copy the code", links: ["https://x.example/a"], codes: ["AB12-CD34"] }, "t1")
    expect(text).toContain("Promise only what the screen shows")
  })

  it("[TOM-AC-17] a device code and its page are the person's step (gh, az, aws sso…)", () => {
    const step = humanStep(
      [
        "! First copy your one-time code: C350-89A5",
        "Press Enter to open github.com in your browser...",
        "Open https://github.com/login/device in a browser",
      ],
      120,
    )
    expect(step).toEqual({
      kind: "outside",
      prompt: "! First copy your one-time code: C350-89A5",
      links: ["https://github.com/login/device"],
      codes: ["C350-89A5"],
    })
  })

  it("[TOM-AC-17] a password, passphrase or token prompt is the person's step (sudo, ssh-keygen, npm login…)", () => {
    for (const prompt of [
      "Enter passphrase (empty for no passphrase): ",
      "Password: ",
      "npm notice Log in on https://registry.npmjs.org/",
      "Paste your API token:",
      "[sudo] password for root:",
    ]) {
      const step = humanStep(["$ something", prompt], 120)
      if (prompt.startsWith("npm notice")) {
        expect(step?.kind).toBe("outside")
        continue
      }
      expect(step?.kind, prompt).toBe("secret")
    }
  })

  it("[TOM-AC-17] an ordinary prompt, menu or output is not", () => {
    expect(humanStep(["root@x:/workspace# ls", "file.txt", "root@x:/workspace# "], 120)).toBeNull()
    expect(humanStep(["? Authenticate Git with your GitHub credentials? (Y/n)"], 120)).toBeNull()
    expect(humanStep(["Select login method:", "❯ 1. Claude account with subscription"], 120)).toBeNull()
  })

  it("[TOM-AC-17] the hand-over text says what to do, links clickable, codes copyable, and never to type the secret", () => {
    const text = handOverText(
      { kind: "outside", prompt: "x", links: ["https://github.com/login/device"], codes: ["C350-89A5"] },
      "term_1",
    )
    expect(text).toContain("A person has to act here")
    expect(text).toContain("<https://github.com/login/device>")
    expect(text).toContain("`C350-89A5`")
    expect(text).toContain("never")
    const secret = handOverText({ kind: "secret", prompt: "Password: ", links: [], codes: [] }, "term_1")
    expect(secret).toContain("type it into the Terminal window themselves")
    for (const t of [text, secret]) {
      expect(t).not.toContain("session card")
      expect(t).toContain("notices")
    }
  })

  it("[TOM-AC-19] the step rides the tool's result too", async () => {
    const res = await runTool(undefined, async () => {
      noteHandOver("term_1", { kind: "secret", prompt: "Password: ", links: [], codes: [] })
      return { content: [{ type: "text" as const, text: "x" }], structuredContent: { terminalId: "term_1" } }
    })
    expect(res.structuredContent).toEqual({
      terminalId: "term_1",
      handOver: { terminalId: "term_1", kind: "secret", prompt: "Password: ", links: [], codes: [] },
    })
  })
})

describe("a person's session that is closed to the agent", () => {
  it("[TOM-AC-15] is named in the list with its title and how to get in", () => {
    const line = closedSessionLine({ terminalId: "term_9", title: "Shell 1" })
    expect(line).toContain('"Shell 1"')
    expect(line).toContain('"Agent off"')
    expect(line).toContain("terminal-request-control")
  })
})

describe("ending a session the agent did not open here", () => {
  it("[TOM-AC-16] is refused until the person said yes", () => {
    expect(destroyRefusal("term_1", "ch_a", "ch_a", false)).toBeNull()
    expect(destroyRefusal("term_1", undefined, "ch_a", false)).toContain("Ask the user first")
    expect(destroyRefusal("term_1", "ch_b", "ch_a", false)).toContain("confirmed=true")
    expect(destroyRefusal("term_1", undefined, "ch_a", true)).toBeNull()
  })
})

describe("the tools say it, in general words", () => {
  const tools = JSON.parse(readFileSync(join(import.meta.dir, "..", "tools.json"), "utf8")).tools as Array<{
    name: string
    description: string
  }>
  const of = (name: string) => tools.find((t) => t.name === name)?.description ?? ""
  it("[TOM-AC-17] there is no program-specific sign-in tool", () => {
    expect(tools.map((t) => t.name)).not.toContain("terminal-sign-in")
  })
  it("[TOM-AC-17] terminal-create says to drive programs like a person and hand over only a person's step", () => {
    expect(of("terminal-create")).toContain("like a person at the keyboard")
    expect(of("terminal-create")).toContain("only where a person has to act")
    expect(of("terminal-create")).not.toContain("stop and tell the user")
  })
  it("[TOM-AC-16] terminal-destroy says to ask first", () => {
    expect(of("terminal-destroy")).toContain("ask the user first")
  })
})

describe("a coding agent CLI is a program the agent installs and runs itself", () => {
  const tools = JSON.parse(readFileSync(join(import.meta.dir, "..", "tools.json"), "utf8")).tools as Array<{
    name: string
    description: string
    inputSchema: { properties: Record<string, unknown> }
  }>
  const create = tools.find((t) => t.name === "terminal-create")!
  it("[TOM-AC-21] terminal-create starts no program of its own: no agent, task or model", () => {
    expect(Object.keys(create.inputSchema.properties)).not.toContain("agent")
    expect(Object.keys(create.inputSchema.properties)).not.toContain("task")
    expect(Object.keys(create.inputSchema.properties)).not.toContain("model")
  })
  it("[TOM-AC-21] it teaches the general way: the package manager, the keys in the environment, the CLI's own config, the hand-over for a login", () => {
    expect(create.description).toContain("package manager")
    expect(create.description).toContain("OPENAI_BASE_URL")
    expect(create.description).toContain("ANTHROPIC_API_KEY")
    expect(create.description).toContain("TEROS_MODELS")
    expect(create.description).toContain("config file")
    expect(create.description).toMatch(/sign-in[^.]*hand/i)
  })
  it("[TOM-AC-28] the machine runs as root: no sudo, and a script that calls sudo is run again without it", () => {
    for (const name of ["terminal-create", "terminal-run"]) {
      const text = tools.find((t) => t.name === name)!.description
      expect(text, name).toContain("do not use sudo")
      expect(text, name).toContain("sudo: command not found")
    }
  })
  it("[TOM-AC-28] when the user names a program to do the work, the agent installs and runs it instead of doing the work itself", () => {
    expect(create.description).toMatch(/names a program/)
    expect(create.description).toMatch(/npm search/)
    expect(create.description).toMatch(/never do its work yourself/i)
  })
  it("[TOM-AC-28] a command the machine does not have gets the way to find and install it, not a reason to do its work instead", () => {
    const hint = missingProgramHint("bash: line 1: mytool: command not found\n")
    expect(hint).toContain("`mytool` is not installed")
    expect(hint).toContain("npm search mytool")
    expect(hint).toMatch(/never do its work yourself/i)
    expect(missingProgramHint("all good\n")).toBe("")
    expect(missingProgramHint("sudo: command not found\n")).toContain("without sudo")
  })
  it("[TOM-AC-30] the terminal for interactive or long programs, Bash for quick commands; files, home and packages shared", () => {
    expect(create.description).toContain("quick commands")
    expect(create.description).toContain("interactive or long programs, steps the person does, and things the person watches")
    expect(create.description).toContain("system packages installed in one show up in the other on first use")
  })
  it("[TOM-AC-29] a person's step is confirmed with the program itself before claiming it worked", () => {
    for (const kind of ["outside", "secret"] as const) {
      const text = handOverText({ kind, prompt: "p", links: ["https://x.example/a"], codes: ["AB12-CD34"] }, "t1")
      expect(text, kind).toContain("before you say it worked")
      expect(text, kind).toContain("status command")
    }
  })
  it("[TOM-AC-26] a program that went quiet waits for input: read what its screen asks, never treat it as a finished task", () => {
    const text = quietTurnText("gh", "0.3 s")
    expect(text).toContain("gh stopped and waits for input")
    expect(text).toContain("read what the screen below asks")
    expect(text).not.toMatch(/next task|finished its turn/)
  })
  it("[TOM-AC-21] a command's result asks for a truthful report of who did the work", () => {
    const run = tools.find((t) => t.name === "terminal-run")!.description
    expect(run).toMatch(/who did the work/)
    expect(run).toMatch(/failed/)
  })
})

describe("the terminal names no program", () => {
  const read = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8")
  const names = /\b(claude|codex|opencode|aider|gemini|goose|crush|cursor-agent|qwen|droid|kimi)\b|\bpi\b/i
  it("[TOM-AC-26] no tool text, translation, description or keyword names a program", () => {
    const { tools } = JSON.parse(read("tools.json"))
    expect(JSON.stringify(tools).match(names)).toBeNull()
    for (const lang of ["en", "es"]) expect(JSON.stringify(JSON.parse(read(`i18n/${lang}.json`)).tools).match(names), lang).toBeNull()
    const manifest = JSON.parse(read("manifest.json"))
    expect(`${manifest.description} ${manifest.keywords.join(" ")}`.match(names)).toBeNull()
  })
  it("[TOM-AC-26] no code names a program: a session's program is the command it runs", () => {
    for (const file of ["src/index.ts", "src/lib.ts"]) {
      const code = read(file)
        .split("\n")
        .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
        .map((l) => l.replace(/\/\/.*$/, ""))
        .join("\n")
      expect(code.match(names), file).toBeNull()
    }
  })
})

describe("the person's step reaches the needs-you inbox", () => {
  it("[TOM-AC-19] a new step is reported once for the session, and cleared when the screen no longer asks", () => {
    const sent: Array<[string, unknown]> = []
    const send = (terminalId: string, handOver: unknown) => sent.push([terminalId, handOver])
    const step = { kind: "outside" as const, prompt: "copy the code", links: ["https://github.com/login/device"], codes: ["AB12-CD34"] }
    reportHandOver("t_gh", step, send)
    reportHandOver("t_gh", step, send)
    reportHandOver("t_gh", null, send)
    reportHandOver("t_gh", null, send)
    reportHandOver("t_other", null, send)
    expect(sent).toEqual([
      ["t_gh", step],
      ["t_gh", null],
    ])
  })
})

describe("a wait that ends on a question", () => {
  it("[TOM-AC-17] says the program waits for input and names the next tool, not 'Still waiting'", () => {
    const screen = ["? Authenticate Git with your GitHub credentials? (Y/n) "]
    expect(inputPrompt(screen)).toBe("? Authenticate Git with your GitHub credentials? (Y/n)")
    const text = waitingForInputText(inputPrompt(screen)!, "t_gh", "60.0 s")
    expect(text).not.toContain("Still waiting")
    expect(text).toContain("waiting for input")
    expect(text).toContain("terminal-send-key")
    expect(text).toContain("will not go on by itself")
  })

  it("[TOM-AC-17] a busy program or a shell prompt is not a question", () => {
    expect(inputPrompt(["Building…", "[=====>    ] 52%"])).toBeNull()
    expect(inputPrompt(["root@x:/workspace# "])).toBeNull()
    expect(inputPrompt(["Press Enter to continue"])).toBe("Press Enter to continue")
  })
})
