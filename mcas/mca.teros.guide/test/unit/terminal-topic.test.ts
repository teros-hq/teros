import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUIDE_TOPICS } from '../../src/content/topics';
import { searchGuide, type SearchGuideOutput } from '../../src/tools/search-guide';

const topic = GUIDE_TOPICS.find((t) => t.id === 'terminal-claude-code');

// biome-ignore lint/suspicious/noExplicitAny: the handler does not use the ToolContext
const CTX: any = {};
const run = (query: string) => searchGuide.handler({ query }, CTX) as Promise<SearchGuideOutput>;

describe('topic terminal-claude-code', () => {
  test('existe y no se dispara de tamaño', () => {
    expect(topic).toBeDefined();
    expect(topic!.body.length).toBeLessThanOrEqual(5800);
  });

  test('[TOM-AC-29] no dice que el terminal arranque o dé de alta un agente de código', () => {
    expect(topic!.body).not.toContain('agent="claude"');
    expect(topic!.body).not.toMatch(/Anthropic/);
    expect(topic!.body).not.toMatch(/no sudo needed|it works too/);
    expect(topic!.body).toContain('do not use sudo');
  });

  test('los core prompts apuntan a este id', () => {
    const prompts = join(import.meta.dir, '../../../../packages/backend/src/prompts');
    for (const file of ['base-agent-core.md', 'base-super-agent-core.md']) {
      expect(readFileSync(join(prompts, file), 'utf8')).toContain('guide topic `terminal-claude-code`');
    }
  });

  test.each([
    ['claude code terminal'],
    ['open claude code with my subscription'],
    ['agent off switch in the terminal'],
    ['claude code login screen api key'],
  ])('search-guide "%s" → top-1', async (query) => {
    const out = await run(query);
    expect(out.results[0]?.id).toBe('terminal-claude-code');
  });

  test.each([
    ['memoria antes de proponer', 'Check the remembered preference first'],
    ['categoría de memoria', '`user_preferences`'],
    ['una mención por conversación', 'At most one mention per conversation'],
    ['un bug en un repo: en la primera respuesta', 'say it in your first reply, before you start'],
    ['no insistir tras un no', 'After a no: no more mentions in this conversation'],
    ['nunca instalar sin sí', 'only after the user\'s explicit yes'],
    ['[TW-AC-11] una persona escribiendo: no escribir', 'don\'t type: wait'],
    ['[TW-AC-13] pedir el control', '`terminal-request-control`'],
    ['cerrar lo que abrió', 'close the sessions you opened'],
  ])('cubre: %s', (_label, needle) => {
    expect(topic!.body).toContain(needle);
  });

  test.each([
    ['dónde corre', "workspace's Linux machine"],
    ['lo ve en directo', 'live'],
    ['[TW-AC-9] el interruptor encendido', '**"Agent"**'],
    ['[TW-AC-9] el interruptor apagado', '**"Agent off"**'],
    ['[TW-AC-9] apagado en la sesión de una persona, encendido en la tuya', 'on in the sessions you open and off in the sessions a person opens'],
    ['[TOM-AC-15] apagado: se lista como cerrada, por su título', 'is listed as closed to you, by its tab\'s title'],
    ['[TW-AC-11] mientras escribes, sus teclas no se envían', 'while you type, their keys are not sent'],
    ['[TW-AC-12] en tu sesión vuelves a escribir tras 60 s', 'typed nothing for 60 s'],
    ['soltarlo', '`terminal-release-control`'],
    ['un clic no cambia nada', 'A click or scroll alone'],
    ['etiquetas en español', '"Agente" / "Agente off"'],
    ['[TW-AC-2] una ventana, una sesión', 'One window, one session'],
    ['[TW-AC-4] la lista de sesiones', '"Sessions"'],
    ['[TW-AC-5] cerrar la ventana no termina la sesión', "Closing a window doesn't end the session"],
    ['[TW-AC-5] terminar la sesión', '"End session"'],
    ['[TOM-AC-12] una máquina Debian del workspace', "the workspace's one Debian machine with one home"],
    ['[TOM-AC-12] eres root', 'You are **root** there'],
    ['[TOM-AC-12] sin sudo', 'do not use sudo'],
    ['[TOM-AC-12] apt install persiste', 'stays installed across restarts'],
    ['[TOM-AC-12] abre un terminal en vez de decir que no puedes', "open one with `terminal-create` and do it, instead of saying you can't"],
    ['[TW-AC-16] las de los agentes las ven los miembros', "visible to the workspace's members"],
    ['[TW-AC-17] solo tu workspace', 'sessions of your own workspace'],
  ])('lo que la persona ve: %s', (_label, needle) => {
    expect(topic!.body).toContain(needle);
  });

  test('[TOM-AC-12] no habla de terminales personales o compartidos ni de espacios', () => {
    expect(topic!.body).not.toMatch(/Personal\*\*|\*\*Shared\*\*|Let the workspace watch|always shared|Bash\*\* is shared|Spaces/);
  });

  test.each([
    ['open a terminal and install gh'],
    ['no sudo root apt install'],
  ])('[TOM-AC-12] search-guide "%s" → top-1', async (query) => {
    const out = await run(query);
    expect(out.results[0]?.id).toBe('terminal-claude-code');
  });

  test('[TOM-AC-19] a request for control is a notice the person allows with the session\'s Agent switch, never Approve / Deny', () => {
    expect(topic!.body).toContain('switching that session to **"Agent"**');
    expect(topic!.body).not.toMatch(/Approve|Deny/);
  });

  test('[TOM-AC-19] the request and the hand-over reach the person in their notices, not in a chat card', () => {
    expect(topic!.body).toContain('notices');
    expect(topic!.body).not.toMatch(/card in the chat|session card/);
  });

  test('[TOM-AC-29] un agente de código es un programa más: nada preinstalado ni preconfigurado', () => {
    expect(topic!.body).toContain('Nothing is preinstalled or preconfigured');
    expect(topic!.body).toContain('install it in the session with its package manager');
    expect(topic!.body).toContain('login screen');
  });

  test('[TOM-AC-17] programas que preguntan: como una persona al teclado; solo se pasa el paso de una persona', () => {
    expect(topic!.body).toContain('drive them like a person at the keyboard');
    expect(topic!.body).toContain('Hand over only where a person has to act');
    expect(topic!.body).toContain('Give links as clickable links and codes as copyable text');
    expect(topic!.body).toContain('Never ask for, receive or type codes, passwords or keys');
    expect(topic!.body).toContain('confirm it with the program itself (its status command) before you say it worked');
    expect(topic!.body).not.toMatch(/terminal-sign-in|stop and tell the user/);
  });

  test('[TOM-AC-18] con tools terminal-* ya están instaladas: nunca ofrecer instalarlas', () => {
    expect(topic!.body).toContain('**Terminal and Bash are already installed** — never offer to install them');
  });

  test('[TOM-AC-16] nunca terminar una sesión que no abrió aquí sin preguntar', () => {
    expect(topic!.body).toContain("Never end a session you didn't open in this conversation without asking");
  });

  test('[TW-AC-22] Teros no gestiona ningún inicio de sesión de Claude: ni tool, ni tarjeta, ni volante', () => {
    expect(topic!.body).toContain('Teros never asks for, stores or shares a Claude sign-in');
    expect(topic!.body).not.toMatch(
      /request-sign-in|request-wheel|release-wheel|the wheel|Take the wheel|Give back to|Give it to|Keep it|volante|Share my Claude sign-in|Open Claude Code to sign in|floating|session's menu/i,
    );
  });

  test('[TW-AC-22] el changelog publicado tampoco nombra lo que ya no existe', () => {
    const root = join(import.meta.dir, '../..');
    for (const file of ['manifest.json', 'i18n/en.json']) {
      expect(readFileSync(join(root, file), 'utf8')).not.toMatch(
        /request-sign-in|request-wheel|release-wheel|Take the wheel|Give back to|Give it to|Keep it"/i,
      );
    }
  });
});
