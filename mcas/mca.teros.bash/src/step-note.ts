const URL = /https?:\/\/\S+/i;

export function endedLinkNote(output: string): string {
  if (!URL.test(output)) return '';
  return (
    '\n(The command has ended: if the program that printed this link was waiting for a person ' +
    '(a sign-in, a code to enter), it is no longer waiting, so do not hand that link or code ' +
    'over. Run it in a terminal instead (terminal-create, then terminal-run), where it keeps ' +
    'waiting, and hand the step over from there.)'
  );
}
