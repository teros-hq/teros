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
    setVisionCatalog([{ modelId: 'zeta-9', modelString: 'zeta-9-2027', vision: true }]);
    expect(pipeline.supportsVision('zeta-9-2027')).toBe(true);
    expect(ImagePipeline.supportsVision('zeta-9-2027')).toBe(true);
    expect(ImagePipeline.supportsVision('ZETA-9')).toBe(true);
    expect(ImagePipeline.resolveVision('ZETA-9')).toEqual({ declared: true, vision: true, reason: 'catalog' });
  });

  it('catalog vision=false is a declared "does not see", distinct from undeclared', () => {
    setVisionCatalog([{ modelString: 'gpt-4o-text-only', vision: false }]);
    expect(ImagePipeline.resolveVision('gpt-4o-text-only')).toEqual({ declared: true, vision: false, reason: 'catalog' });
    expect(pipeline.supportsVision('gpt-4o-text-only')).toBe(false);
  });

  it('a model absent from the catalog is undeclared and NOT guessed from its name', () => {
    setVisionCatalog([{ modelString: 'something-else', vision: false }]);
    expect(lookupCatalogVision('my-llava-local')).toEqual({ found: false });
    for (const m of ['my-llava-local', 'gpt-4o', 'claude-opus-4-6', 'acme-vision-lite']) {
      const r = ImagePipeline.resolveVision(m);
      expect(r.declared).toBe(false);
      expect(r.vision).toBe(false);
      expect(r.reason).toBe('not-in-catalog');
      expect(pipeline.supportsVision(m)).toBe(false);
    }
  });

  it('contradictory entries for one key are a data error: setVisionCatalog throws', () => {
    expect(() =>
      setVisionCatalog([
        { modelString: 'dup-llava', vision: true },
        { modelString: 'dup-llava', vision: false },
      ]),
    ).toThrow(/dup-llava/);
  });

  it('a modelId that collides with another entry modelString with a different value throws', () => {
    expect(() =>
      setVisionCatalog([
        { modelId: 'alpha', modelString: 'alpha-2027', vision: true },
        { modelString: 'alpha', vision: false },
      ]),
    ).toThrow(/alpha/);
  });

  it('a failed setVisionCatalog leaves the previous snapshot untouched (atomic)', () => {
    setVisionCatalog([{ modelString: 'keep-me', vision: true }]);
    expect(() =>
      setVisionCatalog([
        { modelString: 'x', vision: true },
        { modelString: 'x', vision: false },
      ]),
    ).toThrow();
    expect(visionCatalogSize()).toBe(1);
    expect(ImagePipeline.supportsVision('keep-me')).toBe(true);
  });

  it('identical duplicates are not a contradiction', () => {
    expect(() =>
      setVisionCatalog([
        { modelId: 'same', modelString: 'same', vision: true },
        { modelString: 'same', vision: true },
      ]),
    ).not.toThrow();
  });

  it('instance and static agree', () => {
    setVisionCatalog([{ modelString: 'cat-yes', vision: true }]);
    for (const m of ['cat-yes', 'gpt-4o', 'unknown-x']) {
      expect(pipeline.supportsVision(m)).toBe(ImagePipeline.supportsVision(m));
    }
  });

  it('TEROS_VISION_MODEL_PATTERNS no longer has any effect', () => {
    process.env.TEROS_VISION_MODEL_PATTERNS = 'env-model';
    try {
      expect(new ImagePipeline({ allowedDomains: ['example.com'] }).supportsVision('env-model-pro')).toBe(false);
    } finally {
      delete process.env.TEROS_VISION_MODEL_PATTERNS;
    }
  });
});

describe('prepareImages (single decision point; notice goes out-of-band)', () => {
  const pipeline = new ImagePipeline({ allowedDomains: ['example.com'] });
  const img: any = { type: 'file', mime: 'image/png', url: 'https://example.com/a.png' };
  beforeEach(() => setVisionCatalog([{ modelString: 'seer-1', vision: true }, { modelString: 'blind-1', vision: false }]));
  afterEach(() => clearVisionCatalog());

  it('undeclared model: drops, returns plain-language notice, emits to the user sink', async () => {
    const got: UserNotice[] = [];
    const r = await runWithNoticeSink((n) => got.push(n), () => pipeline.prepareImages('ghost-9', [img], 'anthropic', 'user message'));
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
  it('explicit adapter override counts as declared', async () => {
    const r = await pipeline.prepareImages('ghost-9', [img], 'openai', 'user message', false);
    expect(r.notice).toContain('no admite imágenes');
  });
  it('processing failure is a visible notice, not silence', async () => {
    const got: UserNotice[] = [];
    const broken = new ImagePipeline({ allowedDomains: ['example.com'] });
    (broken as any).processImages = async () => { throw new Error('corrupt png'); };
    const r = await runWithNoticeSink((n) => got.push(n), () => broken.prepareImages('seer-1', [img], 'anthropic', 'user message'));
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
