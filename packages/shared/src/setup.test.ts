import { describe, expect, it } from 'bun:test';
import {
  APP_NOT_CONFIGURED,
  buildAppNotConfigured,
  parseAppNotConfigured,
  type Requirement,
  summarizeRequirements,
} from './setup.js';

function req(level: Requirement['level'], state: Requirement['state']): Requirement {
  return { id: `${level}.${state}`, kind: 'feature', title: 't', level, who: 'operator', state, source: 'none' };
}

describe('summarizeRequirements', () => {
  it('counts required and recommended, never optional or unavailable', () => {
    const s = summarizeRequirements([
      req('required', 'ready'),
      req('recommended', 'missing'),
      req('recommended', 'broken'),
      req('recommended', 'ready'),
      req('recommended', 'unavailable'),
      req('optional', 'missing'),
    ]);
    expect(s).toEqual({ ready: 2, total: 4, pendingRecommended: 2 });
  });
});

describe('APP_NOT_CONFIGURED', () => {
  const result = buildAppNotConfigured({
    app: 'Gmail',
    appId: 'app_1',
    missing: [{ id: 'app.mca.google.gmail', title: 'Google OAuth client', who: 'operator', where: 'Setup > Apps > Gmail' }],
  });

  it('has the fixed shape and a message the agent can relay', () => {
    expect(result.error).toBe(APP_NOT_CONFIGURED);
    expect(result.message).toBe(
      'Gmail cannot run yet. This Teros is missing: Google OAuth client. An admin sets it up in Setup > Apps > Gmail. Nothing was sent. Do not retry; tell the person what is missing and where it is set up.',
    );
  });

  it('ends at the admin line for a person, and keeps the agent sentence for an agent', () => {
    const person = buildAppNotConfigured({
      app: 'Gmail',
      missing: result.missing,
      audience: 'person',
    });
    expect(person.message).toBe(
      'Gmail cannot run yet. This Teros is missing: Google OAuth client. An admin sets it up in Setup > Apps > Gmail.',
    );
    expect(result.message).toContain('Do not retry');
  });

  it('round-trips through a tool output string and rejects anything else', () => {
    expect(parseAppNotConfigured(JSON.stringify(result))).toEqual(result);
    expect(parseAppNotConfigured('Error: something')).toBeNull();
    expect(parseAppNotConfigured('{"error":"MCA_NOT_READY"}')).toBeNull();
    expect(parseAppNotConfigured('{"error":"APP_NOT_CONFIGURED"')).toBeNull();
  });
});
