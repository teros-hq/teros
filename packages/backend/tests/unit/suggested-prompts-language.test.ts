import { describe, expect, it } from "bun:test"
import { isCloudEdition } from "@teros/shared"
import { SuggestedPromptsService } from "../../src/services/suggested-prompts-service"

async function promptSent(): Promise<string> {
  let captured = ""
  const channelManager = {
    getMessages: async () => ({ messages: [{ role: "user", content: { type: "text", text: "My dog is called Pimiento" } }] }),
    getChannel: async () => ({ userId: "user_1" }),
  }
  const internalLLM = {
    perPerson: false,
    forUser: () => ({
      generateStructured: async (prompt: string) => {
        captured = prompt
        return '{"prompts":["Tell me more","What else"]}'
      },
    }),
  }
  await new SuggestedPromptsService(channelManager as any, internalLLM as any).generateForChannel("ch_1")
  return captured
}

describe(`suggested prompts language rule (${isCloudEdition() ? "cloud" : "self-hosted"})`, () => {
  it("self-hosted asks for the user's language with no Spanish example; the cloud keeps the origin/dev text", async () => {
    const prompt = await promptSent()
    if (isCloudEdition()) {
      expect(prompt).toContain('- Write as the USER, first person ("Revisa...", "I want...", depending on language)\n')
      expect(prompt).toContain("- Same language as the conversation (if the conversation is in Spanish, write in Spanish)\n")
    } else {
      expect(prompt).not.toContain("Revisa")
      expect(prompt).not.toContain("Spanish")
      expect(prompt).toContain("- Write in the language of the user's last message\n")
    }
  })
})
