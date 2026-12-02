/**
 * Error text for a file-processor input that does not exist.
 *
 * Agents often pass a chat upload by its URL or by a guessed path (in
 * production one agent tried 20 paths for a PDF the user had sent). The file
 * the user uploaded in chat is not in the workspace until it is copied there,
 * so the error keeps the path it looked for and says how to bring the upload
 * in: the conversations app's import-attachment tool, by the file name shown
 * in the chat.
 *
 * @param inputPath - The path the tool looked for.
 * @spec TCR-REQ-9
 */
export function fileNotFoundMessage(inputPath: string): string {
  return (
    `File not found: ${inputPath}. ` +
    "If this is a file the user uploaded in chat, copy it into the workspace first with the " +
    "conversations app's import-attachment tool (by the file name shown in the chat), " +
    "then use the workspacePath it returns."
  )
}
