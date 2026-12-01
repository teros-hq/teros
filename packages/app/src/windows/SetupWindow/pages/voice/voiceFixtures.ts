import { emptyLocalServiceStatus, type LocalServiceView, type Requirement, type SetupField } from "@teros/shared"
import type { OnlineTest } from "./VoiceOnline"
import type { VoiceServiceId } from "./voiceModel"

export type VoiceFixtureName =
  | "voice-choose"
  | "voice-local"
  | "voice-local-installing"
  | "voice-local-active"
  | "voice-online"
  | "voice-online-eleven"
  | "voice-online-server"
  | "voice-online-error"
  | "voice-online-active"

export interface VoiceFixture {
  item: Requirement
  view: "choose" | "local" | "online" | null
  service?: VoiceServiceId
  test?: OnlineTest
  check?: "ok"
}

const OFFER: LocalServiceView["offer"] = {
  id: "whisper",
  defaultVariant: "small",
  variants: [{ id: "small", downloadBytes: 1_029_000_000, diskBytes: 2_700_000_000, memoryBytes: 700_000_000, recommended: true }],
}

function fields(values: Record<string, string>, keySet: boolean): SetupField[] {
  return [
    { key: "provider", label: "Service", secret: false, required: true, isSet: true, value: values.provider ?? "whisper" },
    { key: "baseUrl", label: "Address", secret: false, required: false, isSet: true, value: values.baseUrl ?? "" },
    { key: "model", label: "Model", secret: false, required: false, isSet: true, value: values.model ?? "" },
    { key: "apiKey", label: "Key", secret: true, required: false, isSet: keySet },
  ]
}

function base(state: "ready" | "missing", local?: LocalServiceView, f: SetupField[] = fields({}, false)): Requirement {
  return {
    id: "voice.notes",
    kind: "feature",
    title: "Voice notes",
    level: "recommended",
    who: "operator",
    state,
    source: state === "ready" ? "product" : "none",
    editable: true,
    fields: f,
    ...(local ? { local } : {}),
  }
}

const absent: LocalServiceView = { offer: OFFER, status: emptyLocalServiceStatus("whisper"), active: false }

function installing(): LocalServiceView {
  const status = emptyLocalServiceStatus("whisper", "installing")
  status.variant = "small"
  status.steps[0] = { id: "image", state: "done", doneBytes: 541_000_000, totalBytes: 541_000_000 }
  status.steps[1] = { id: "files", state: "running", doneBytes: 120_000_000, totalBytes: 488_000_000 }
  return { offer: OFFER, status, active: false }
}

function active(): LocalServiceView {
  const status = emptyLocalServiceStatus("whisper", "ready")
  status.variant = "small"
  status.diskBytes = 2_700_000_000
  status.memoryBytes = 378_000_000
  return { offer: OFFER, status, active: true }
}

export function voiceFixture(name: string): VoiceFixture | null {
  switch (name) {
    case "voice-choose":
      return { item: base("missing", absent), view: "choose" }
    case "voice-local":
      return { item: base("missing", absent), view: "local" }
    case "voice-local-installing":
      return { item: base("missing", installing()), view: "local" }
    case "voice-local-active":
      return { item: base("ready", active()), view: null }
    case "voice-online":
      return { item: base("missing", absent), view: "online", service: "openai" }
    case "voice-online-eleven":
      return { item: base("missing", absent), view: "online", service: "eleven" }
    case "voice-online-server":
      return { item: base("missing", absent), view: "online", service: "server" }
    case "voice-online-error":
      return {
        item: base("missing", absent),
        view: "online",
        service: "server",
        test: { kind: "failed", code: "unreachable", detail: "ECONNREFUSED · my-server:8000" },
      }
    case "voice-online-active":
      return {
        item: base("ready", absent, fields({ provider: "whisper", baseUrl: "https://api.openai.com/v1", model: "whisper-1" }, true)),
        view: null,
        check: "ok",
      }
    default:
      return null
  }
}
