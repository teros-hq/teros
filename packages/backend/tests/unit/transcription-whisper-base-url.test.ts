import { afterEach, describe, expect, it, mock } from "bun:test"
import { isCloudEdition } from "@teros/shared"
import { writeFileSync, mkdtempSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type { SecretsManager } from "../../src/secrets/secrets-manager"
import { TranscriptionProviderFactory } from "../../src/services/transcription/TranscriptionProviderFactory"
import { WhisperTranscriptionProvider } from "../../src/services/transcription/WhisperTranscriptionProvider"

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

function audioFile(): string {
  const file = join(mkdtempSync(join(tmpdir(), "whisper-")), "note.wav")
  writeFileSync(file, Buffer.from("RIFF"))
  return file
}

function captureFetch() {
  const calls: Array<{ url: string; body: FormData }> = []
  globalThis.fetch = mock(async (url: string, init: { body: FormData }) => {
    calls.push({ url, body: init.body })
    return new Response(JSON.stringify({ text: "hola" }), { status: 200 })
  }) as unknown as typeof fetch
  return calls
}

describe("Whisper provider base URL", () => {
  it("defaults to the OpenAI endpoint", async () => {
    const calls = captureFetch()
    const provider = new WhisperTranscriptionProvider({ apiKey: "k" })
    await provider.transcribe(audioFile())
    expect(calls[0].url).toBe("https://api.openai.com/v1/audio/transcriptions")
    expect(calls[0].body.get("model")).toBe("whisper-1")
  })

  it("uses a custom base URL and strips trailing slashes", async () => {
    const calls = captureFetch()
    const provider = new WhisperTranscriptionProvider({
      apiKey: "k",
      baseUrl: "https://stt.example.test/v1/",
      model: "whisper",
    })
    const result = await provider.transcribe(audioFile())
    expect(calls[0].url).toBe("https://stt.example.test/v1/audio/transcriptions")
    expect(calls[0].body.get("model")).toBe("whisper")
    expect(result.text).toBe("hola")
  })

  it.if(!isCloudEdition())("the factory reads baseUrl and model from transcription.json", async () => {
    const calls = captureFetch()
    const sm = {
      system: mock((name: string) =>
        name === "transcription"
          ? { provider: "whisper", whisper: { baseUrl: "https://stt.example.test/v1", model: "whisper" } }
          : { apiKey: "k" },
      ),
    } as unknown as SecretsManager
    const provider = TranscriptionProviderFactory.create(sm, { provider: "whisper" })
    await provider.transcribe(audioFile())
    expect(calls[0].url).toBe("https://stt.example.test/v1/audio/transcriptions")
    expect(calls[0].body.get("model")).toBe("whisper")
  })
})
