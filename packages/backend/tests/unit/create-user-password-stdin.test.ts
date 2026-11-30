import { describe, expect, it } from "bun:test"
import { join } from "node:path"

const script = join(import.meta.dir, "../../src/scripts/create-user.ts")

async function run(password: string, stdin: string) {
  const proc = Bun.spawn(
    ["sh", "-c", 'printf "%s" "$STDIN_TEXT" | exec "$BUN" "$SCRIPT" someone@example.com "$PASSWORD" Someone'],
    {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        BUN: process.execPath,
        SCRIPT: script,
        PASSWORD: password,
        STDIN_TEXT: stdin,
        MONGODB_URI: "mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=300&connectTimeoutMS=300",
      },
    },
  )
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  await proc.exited
  return out + err
}

describe("create-user reads the password from stdin when it is -", () => {
  it("takes the first stdin line as the password, so it is not on the process list", async () => {
    const output = await run("-", "correct-horse-1\nignored\n")
    expect(output).not.toContain("Password must be at least 8 characters")
    expect(output).toContain("Connecting to MongoDB")
    expect(output).not.toContain("correct-horse-1")
  }, 20000)

  it("still checks the length of a password read from stdin", async () => {
    const output = await run("-", "short\n")
    expect(output).toContain("Password must be at least 8 characters")
  }, 20000)
})
