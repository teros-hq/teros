import { describe, expect, it } from 'bun:test';
import { endedLinkNote } from '../src/step-note';

describe('a link printed by a command that has ended', () => {
  it('[TOM-AC-30] any URL in the output of an ended command gets the note, whatever the language', () => {
    for (const output of [
      '! First copy your one-time code: D14F-83DB\nOpen https://github.com/login/device\n',
      'Abra https://example.org/activar e introduzca el código 1234\n',
      'https://example.org/x',
    ]) {
      const note = endedLinkNote(output);
      expect(note, output).toContain('has ended');
      expect(note, output).toContain('terminal-create');
    }
  });

  it('[TOM-AC-30] output with no URL gets no note', () => {
    expect(endedLinkNote('a\nb\n')).toBe('');
  });
});
