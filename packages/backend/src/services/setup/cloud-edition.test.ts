import { describe, expect, test } from 'bun:test';
import { join } from 'path';

const SCRIPT = `
import { McaOAuth } from './src/auth/mca-oauth';
import { SecretsManager } from './src/secrets/secrets-manager';
import { bootLocalServices, bootSetupService } from './src/services/setup/boot';
import { createLocalServiceRunners } from './src/services/local-services/agent-setup';
import { signUpStatus } from './src/services/setup/sign-up-status';
import { isCloudEdition } from '@teros/shared';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const PERPLEXITY = {
  mcaId: 'mca.perplexity', name: 'Perplexity AI', description: '',
  execution: { command: 'bun', args: [] },
  availability: { enabled: true, multi: false, system: false, hidden: false, role: 'user' },
  systemSecrets: ['APIKEY'], userSecrets: [], auth: { type: 'apikey' },
};
const GMAIL = { ...PERPLEXITY, mcaId: 'mca.google.gmail', name: 'Gmail', auth: { type: 'oauth2', provider: 'google' }, systemSecrets: ['CLIENT_ID', 'CLIENT_SECRET'] };
const db = { collection: () => ({ findOne: async (q) => [PERPLEXITY, GMAIL].find((e) => e.mcaId === q?.mcaId) ?? null, find: () => ({ toArray: async () => [PERPLEXITY, GMAIL] }) }) };
const sm = new SecretsManager(mkdtempSync(join(tmpdir(), 'teros-cloud-')));
await sm.load();
const oauth = new McaOAuth(db, { get: async () => null }, { mca: () => undefined }, db.collection());
const auth = await oauth.getAuthStatus('u1', 'app_1', PERPLEXITY);
const setup = bootSetupService(db, sm);
const out = {
  cloud: isCloudEdition(),
  edition: setup.edition(),
  authStatus: auth.status,
  gatePerplexity: await setup.appGate({ mcaId: 'mca.perplexity' }),
  gateGmail: await setup.appGate({ mcaId: 'mca.google.gmail' }),
  catalog: setup.catalogSetup(GMAIL),
  signUp: signUpStatus(isCloudEdition(), false),
  save: await setup.save('memory', {}, 'u1').then(() => 'saved', (e) => e.code),
  localManager: bootLocalServices(sm, {}),
  localRunners: createLocalServiceRunners(process.env, {}) ?? null,
  localInstall: await setup.localServiceInstall('voice.notes', 'small', 'u1').then(() => 'ran', (e) => e.code),
};
console.log('RESULT ' + JSON.stringify(out));
`;

describe('cloud edition (TEROS_EDITION=cloud, no other configuration)', () => {
  test('nothing from Setup blocks or changes: no gate, no new auth status, sign-up as today, no save', () => {
    const backend = join(import.meta.dir, '..', '..', '..');
    const run = Bun.spawnSync([process.execPath, '-e', SCRIPT], {
      cwd: backend,
      env: { ...process.env, TEROS_EDITION: 'cloud' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const line = run.stdout.toString().split('\n').find((l) => l.startsWith('RESULT '));
    if (!line) throw new Error(run.stderr.toString().slice(-2000));
    expect(JSON.parse(line.slice(7))).toEqual({
      cloud: true,
      edition: 'cloud',
      authStatus: 'not_required',
      gatePerplexity: null,
      gateGmail: null,
      catalog: null,
      signUp: { emailCode: true },
      save: 'NOT_AVAILABLE_IN_EDITION',
      localManager: null,
      localRunners: null,
      localInstall: 'NOT_AVAILABLE_IN_EDITION',
    });
  }, 60_000);
});
