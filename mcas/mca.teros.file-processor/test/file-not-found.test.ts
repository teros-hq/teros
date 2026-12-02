import { describe, expect, it } from "bun:test"
import { readFileSync } from "fs"
import { join } from "path"
import { fileNotFoundMessage } from "../src/utils/file-not-found.js"

describe("TCR — file-processor points to chat uploads", () => {
  it("[TCR-AC-9] a missing input returns its path and the import-attachment hint", () => {
    const message = fileNotFoundMessage("https://be.teros.ai/static/uploads/ref_123.pdf")

    expect(message).toContain("File not found: https://be.teros.ai/static/uploads/ref_123.pdf")
    expect(message).toContain("conversations app's import-attachment tool")
    expect(message).toContain("file name shown in the chat")
  })

  it("[TCR-AC-9] every not-found error of file-processor, file-to-markdown included, uses the hint", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "index.ts"), "utf8")

    expect(source).not.toContain("`File not found: ${inputPath}`")
    const fileToMarkdown = source.slice(source.indexOf("server.tool('file-to-markdown'"))
    expect(fileToMarkdown.slice(0, fileToMarkdown.indexOf("server.tool(", 10))).toContain(
      "fileNotFoundMessage(inputPath)",
    )
  })
})
