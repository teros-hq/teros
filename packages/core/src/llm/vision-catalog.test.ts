import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ImagePipeline } from './ImagePipeline';
import { emitUserNotice, runWithNoticeSink, type UserNotice } from './notice-context';
import { clearVisionCatalog, lookupCatalogVision, setVisionCatalog, visionCatalogSize } from './vision-catalog';

describe('vision resolution — catalog or nothing (no name patterns)', () => {
  const pipeline = new ImagePipeline({ allowedDomains: ['example.com'] });

  beforeEach(() => {
    clearVisionCatalog();
  });
  afterEach(() => clearVisionCatalog());

  it('catalog vision=true wins regardless of the name; modelId is also a key', () => {
    setVisionCatalog([{ provider: 'acme', modelId: 'zeta-9', modelString: 'zeta-9-2027', vision: true }]);
    expect(pipeline.supportsVision('acme', 'zeta-9-2027')).toBe(true);
    expect(ImagePipeline.supportsVision('acme', 'zeta-9-2027')).toBe(true);
    expect(ImagePipeline.supportsVision('acme', 'ZETA-9')).toBe(true);
    expect(ImagePipeline.resolveVision('acme', 'ZETA-9')).toEqual({ declared: true, vision: true, reason: 'catalog' });
  });

  it('catalog vision=false is a declared "does not see", distinct from undeclared', () => {
    setVisionCatalog([{ provider: 'acme', modelString: 'gpt-4o-text-only', vision: false }]);
    expect(ImagePipeline.resolveVision('acme', 'gpt-4o-text-only')).toEqual({ declared: true, vision: false, reason: 'catalog' });
    expect(pipeline.supportsVision('acme', 'gpt-4o-text-only')).toBe(false);
  });

  it('a model absent from the catalog is undeclared and NOT guessed from its name', () => {
    setVisionCatalog([{ provider: 'acme', modelString: 'something-else', vision: false }]);
    expect(lookupCatalogVision('acme', 'my-llava-local')).toEqual({ found: false });
    for (const m of ['my-llava-local', 'gpt-4o', 'claude-opus-4-6', 'acme-vision-lite']) {
      const r = ImagePipeline.resolveVision('acme', m);
      expect(r.declared).toBe(false);
      expect(r.vision).toBe(false);
      expect(r.reason).toBe('not-in-catalog');
      expect(pipeline.supportsVision('acme', m)).toBe(false);
    }
  });

  it('the same modelString under DIFFERENT providers resolves independently (the pair is the key)', () => {
    // Real case (2026-12-01): glm5.3 is vision-capable at helmcode but text-only
    // at nan-builders. A global modelString key collapsed these into one row.
    setVisionCatalog([
      { provider: 'helmcode', modelString: 'glm5.3', vision: true },
      { provider: 'nan-builders', modelString: 'glm5.3', vision: false },
    ]);
    expect(ImagePipeline.resolveVision('helmcode', 'glm5.3').vision).toBe(true);
    expect(ImagePipeline.resolveVision('nan-builders', 'glm5.3').vision).toBe(false);
    expect(visionCatalogSize()).toBe(2);
  });

  it('provider is matched case-insensitively and trimmed', () => {
    setVisionCatalog([{ provider: 'Helmcode', modelString: 'glm5.3', vision: true }]);
    expect(ImagePipeline.supportsVision(' helmcode ', 'GLM5.3')).toBe(true);
  });

  it('contradictory entries for one (provider, modelString) key are a data error: setVisionCatalog throws', () => {
    expect(() =>
      setVisionCatalog([
        { provider: 'acme', modelString: 'dup-llava', vision: true },
        { provider: 'acme', modelString: 'dup-llava', vision: false },
      ]),
    ).toThrow(/acme:dup-llava/);
  });

  it('a modelId that collides with another entry modelString of the SAME provider with a different value throws', () => {
    expect(() =>
      setVisionCatalog([
        { provider: 'acme', modelId: 'alpha', modelString: 'alpha-2027', vision: true },
        { provider: 'acme', modelString: 'alpha', vision: false },
      ]),
    ).toThrow(/acme:alpha/);
  });

  it('the same collision across DIFFERENT providers is not a contradiction', () => {
    expect(() =>
      setVisionCatalog([
        { provider: 'acme', modelId: 'alpha', modelString: 'alpha-2027', vision: true },
        { provider: 'other', modelString: 'alpha', vision: false },
      ]),
    ).not.toThrow();
  });

  it('a failed setVisionCatalog leaves the previous snapshot untouched (atomic)', () => {
    setVisionCatalog([{ provider: 'acme', modelString: 'keep-me', vision: true }]);
    expect(() =>
      setVisionCatalog([
        { provider: 'acme', modelString: 'x', vision: true },
        { provider: 'acme', modelString: 'x', vision: false },
      ]),
    ).toThrow();
    expect(visionCatalogSize()).toBe(1);
    expect(ImagePipeline.supportsVision('acme', 'keep-me')).toBe(true);
  });

  it('identical duplicates are not a contradiction', () => {
    expect(() =>
      setVisionCatalog([
        { provider: 'acme', modelId: 'same', modelString: 'same', vision: true },
        { provider: 'acme', modelString: 'same', vision: true },
      ]),
    ).not.toThrow();
  });

  it('instance and static agree', () => {
    setVisionCatalog([{ provider: 'acme', modelString: 'cat-yes', vision: true }]);
    for (const m of ['cat-yes', 'gpt-4o', 'unknown-x']) {
      expect(pipeline.supportsVision('acme', m)).toBe(ImagePipeline.supportsVision('acme', m));
    }
  });

  it('TEROS_VISION_MODEL_PATTERNS no longer has any effect', () => {
    process.env.TEROS_VISION_MODEL_PATTERNS = 'env-model';
    try {
      expect(new ImagePipeline({ allowedDomains: ['example.com'] }).supportsVision('acme', 'env-model-pro')).toBe(false);
    } finally {
      delete process.env.TEROS_VISION_MODEL_PATTERNS;
    }
  });
});

describe('prepareImages (single decision point; notice goes out-of-band)', () => {
  const pipeline = new ImagePipeline({ allowedDomains: ['example.com'] });
  const img: any = { type: 'file', mime: 'image/png', url: 'https://example.com/a.png' };
  beforeEach(() => setVisionCatalog([{ provider: 'openai', modelString: 'seer-1', vision: true }, { provider: 'openai', modelString: 'blind-1', vision: false }]));
  afterEach(() => clearVisionCatalog());

  it('undeclared model: drops, returns plain-language notice, emits to the user sink', async () => {
    const got: UserNotice[] = [];
    const r = await runWithNoticeSink((n) => got.push(n), () => pipeline.prepareImages('ghost-9', [img], 'openai', 'user message'));
    expect(r.images.size).toBe(0);
    expect(r.notice).toBe('Este modelo (ghost-9) no está declarado en el catálogo, por eso no puedo ver la imagen. No es un fallo del agente: hay que declararlo en el catálogo de modelos.');
    expect(got).toEqual([{ level: 'error', code: 'vision_model_not_in_catalog', text: r.notice! }]);
  });
  it('declared without vision: warning with a different code', async () => {
    const got: UserNotice[] = [];
    await runWithNoticeSink((n) => got.push(n), () => pipeline.prepareImages('blind-1', [img], 'openai', 'tool result'));
    expect(got[0].code).toBe('vision_not_supported');
    expect(got[0].level).toBe('warning');
  });
  it('the same modelString is per-provider: declared vision for one provider does not leak to another', async () => {
    setVisionCatalog([{ provider: 'helmcode', modelString: 'glm5.3', vision: true }]);
    const got: UserNotice[] = [];
    const r = await runWithNoticeSink((n) => got.push(n), () => pipeline.prepareImages('glm5.3', [img], 'nan-builders', 'user message'));
    expect(r.images.size).toBe(0);
    expect(got[0].code).toBe('vision_model_not_in_catalog');
    const ok = await pipeline.prepareImages('glm5.3', [img], 'helmcode', 'user message');
    expect(ok.notice).toBeNull();
  });
  it('explicit adapter override counts as declared', async () => {
    const r = await pipeline.prepareImages('ghost-9', [img], 'openai', 'user message', false);
    expect(r.notice).toContain('no admite imágenes');
  });
  it('processing failure is a visible notice, not silence', async () => {
    const got: UserNotice[] = [];
    const broken = new ImagePipeline({ allowedDomains: ['example.com'] });
    (broken as any).processImages = async () => { throw new Error('corrupt png'); };
    const r = await runWithNoticeSink((n) => got.push(n), () => broken.prepareImages('seer-1', [img], 'openai', 'user message'));
    expect(r.images.size).toBe(0);
    expect(r.notice).toContain('corrupt png');
    expect(got[0].code).toBe('vision_image_unreadable');
  });
  it('a throwing sink is logged, not swallowed (emit returns false)', () => {
    const ok = runWithNoticeSink(() => { throw new Error('boom'); }, () => emitUserNotice({ level: 'error', code: 'c', text: 't' }));
    expect(ok).toBe(false);
  });
  it('no images: no notice, no sink call', async () => {
    const got: UserNotice[] = [];
    const r = await runWithNoticeSink((n) => got.push(n), () => pipeline.prepareImages('ghost-9', [], 'openai', 'x'));
    expect(r.notice).toBeNull();
    expect(got).toEqual([]);
  });
  it('outside a turn (no sink) still logs and returns the notice', async () => {
    expect((await pipeline.prepareImages('ghost-9', [img], 'openai', 'x')).notice).not.toBeNull();
  });
});
