
describe('voice notes key reuse', () => {
  const stored = { provider: 'whisper', whisper: { baseUrl: 'https://api.openai.com/v1', model: 'whisper-1', apiKey: 'sk-saved' } };

  test('the saved key stays when the same service is tested without retyping it', async () => {
    const { mergeSecrets, VOICE_NOTES_FORM } = await import('./forms');
    const merged = mergeSecrets(VOICE_NOTES_FORM, { provider: 'whisper', baseUrl: 'https://api.openai.com/v1/' }, stored);
    expect(merged.apiKey).toBe('sk-saved');
  });

  test('the saved key never travels to another address or service', async () => {
    const { mergeSecrets, VOICE_NOTES_FORM } = await import('./forms');
    expect(mergeSecrets(VOICE_NOTES_FORM, { provider: 'whisper', baseUrl: 'http://mine:8000/v1' }, stored).apiKey).toBe('');
    expect(mergeSecrets(VOICE_NOTES_FORM, { provider: 'elevenlabs' }, stored).apiKey).toBe('');
  });
});
