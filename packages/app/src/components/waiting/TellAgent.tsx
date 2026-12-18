/**
 * The chat's Composer in place of the controls of a card: what the person says
 * goes to the agent, written or as a voice note (DECI-REQ-13, WAIT-REQ-5).
 */
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { audioToBase64 } from "../../hooks/chat/useChatInput"
import type { UploadedFile } from "../../hooks/useFileUpload"
import type { DecisionWords } from "../../services/DecisionApi"
import { useChatPane } from "../chat/bubbles/shared"
import { type AudioRecording, InputComposer } from "../InputComposer"
import { Btn } from "../ui/ds"

/** What the person sends: text, a voice note, files. */
export type Said = [text: string, audio?: AudioRecording, files?: UploadedFile[]]

/** What the person says, as it is sent. */
export async function wordsOf([text, audio, files = []]: Said): Promise<DecisionWords> {
  const note = audio ? await audioToBase64(audio) : null
  return {
    text,
    ...(audio && note
      ? { audio: { data: note.base64Data, mimeType: note.mimeType, seconds: audio.duration } }
      : {}),
    files: files.map((f) => ({ name: f.originalName, url: f.url })),
  }
}

export function TellAgent({
  draftKey,
  placeholder,
  onSend,
  onBack,
}: {
  /** What is half written is kept under it. */
  draftKey: string
  placeholder: string
  onSend: (...said: Said) => Promise<{ success: boolean }>
  /** Absent when there are no controls to go back to. */
  onBack?: () => void
}) {
  const { t } = useTranslation()
  const pane = useChatPane()
  // The Composer brings the side padding of the chat, which the card already has.
  const side = pane.narrow ? 10 : pane.compact ? 14 : 28
  return (
    <View testID="decision-composer" style={{ gap: 4 }}>
      <View style={{ marginHorizontal: -side, marginVertical: -8 }}>
        <InputComposer channelId={draftKey} placeholder={placeholder} onSend={onSend} />
      </View>
      {onBack ? (
        <Btn
          variant="ghost"
          testID="decision-back"
          onPress={onBack}
          style={{ alignSelf: "flex-start", marginLeft: -12 }}
        >
          {t("decisions.back")}
        </Btn>
      ) : null}
    </View>
  )
}
