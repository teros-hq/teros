/**
 * Public types of the @teros/ocr core.
 * Designed so a future Teros MCA can expose them 1:1 as a tool.
 */
type OcrLanguage = 'spa' | 'eng';
type InputType = 'pdf' | 'image' | 'unknown';
type PageSource = 'ocr' | 'embedded';
type OutputFormat = 'text' | 'json' | 'markdown';
interface PreprocessOptions {
    /** Greyscale + contrast normalisation. Default: true */
    normalize?: boolean;
    /** Adaptive threshold (binarisation). Default: 'auto' — only if the initial confidence is low */
    threshold?: boolean | 'auto';
    /** Upscale if the image is small (< minWidth px wide). Default: true */
    upscale?: boolean;
    /** Minimum width that triggers the upscale. Default: 1500 */
    minWidth?: number;
}
interface OcrOptions {
    /** OCR engine languages. Default: ['spa'] */
    languages?: OcrLanguage[];
    /** Image preprocessing. `false` turns it off. Default: document preset */
    preprocess?: PreprocessOptions | false;
    /** Pages to process (1-indexed). Default: 'all' */
    pages?: number[] | 'all';
    /** Safety limit on pages. Default: 100 */
    maxPages?: number;
    /** Confidence threshold (0-100) below which a zone is marked with ⚠️. Default: 60 */
    lowConfidenceThreshold?: number;
    /** Progress callback (for agent/MCA reporting) */
    onProgress?: (p: {
        page: number;
        totalPages: number;
        stage: 'extract' | 'preprocess' | 'ocr' | 'orientation';
    }) => void;
    /** Cache directory for traineddata. Default: node_modules/.cache/teros-ocr */
    cachePath?: string;
    /**
     * Tesseract Page Segmentation Mode. Default: 'auto' (it starts at 3 and retries
     * at 4 if the confidence is low — key for layouts with columns/headers).
     * '3' = classic auto · '4' = single column of variable size (forced from the start).
     */
    psm?: 'auto' | '3' | '4';
    /** Target DPI for rendering composed PDF pages. Default: 360 (scale 5.0). */
    dpi?: number;
    /**
     * Automatic orientation (teros local patch). If a page's confidence is
     * low, it tries 0/90/180/270° and applies the rotation that reads best. Default: true.
     */
    autoRotate?: boolean;
}
interface OcrWord {
    text: string;
    confidence: number;
}
interface PageResult {
    pageNumber: number;
    text: string;
    /** Mean confidence 0-100. For 'embedded' pages it is 100 (faithful text). */
    confidence: number;
    source: PageSource;
    /** Words/zones below the confidence threshold (OCR only) */
    lowConfidenceWords: OcrWord[];
    durationMs: number;
    /** Page-specific warnings (e.g. "sin imagen extraíble") */
    warnings: string[];
    /** Rotation applied (degrees, clockwise) if the page was reoriented automatically */
    rotation?: 90 | 180 | 270;
}
interface OcrResult {
    /** Full text, pages concatenated with separators */
    text: string;
    pages: PageResult[];
    languages: OcrLanguage[];
    /** Input type detected by magic bytes */
    inputType: InputType;
    engine: 'tesseract.js-wasm' | 'embedded-text';
    /** Mean confidence of the OCR pages (embedded ones do not count) */
    meanConfidence: number | null;
    totalDurationMs: number;
    warnings: string[];
}
declare class OcrError extends Error {
    readonly code: 'UNSUPPORTED_INPUT' | 'EMPTY_DOCUMENT' | 'PAGE_WITHOUT_IMAGE' | 'ENGINE_FAILURE' | 'INVALID_OPTIONS';
    readonly cause?: unknown | undefined;
    constructor(message: string, code: 'UNSUPPORTED_INPUT' | 'EMPTY_DOCUMENT' | 'PAGE_WITHOUT_IMAGE' | 'ENGINE_FAILURE' | 'INVALID_OPTIONS', cause?: unknown | undefined);
}

declare function extractText(input: Buffer | Uint8Array, options?: OcrOptions): Promise<OcrResult>;

/**
 * Input type detection by magic bytes (never by extension).
 */

declare function detectInputType(input: Buffer | Uint8Array): InputType;

/**
 * Output formatters for the OcrResult.
 *
 * The markdown format is meant to be post-processed by an LLM:
 *  - page separators with source and confidence,
 *  - low-confidence zones marked with ⚠️ so the model knows
 *    what it can reconstruct with judgement and what it must not touch.
 */

declare function toMarkdown(result: OcrResult): string;
declare function toText(result: OcrResult): string;
declare function toJson(result: OcrResult): string;
interface RenderedPage {
    pageNumber: number;
    /** Colour PNG of the page (white background) */
    png: Buffer;
    width: number;
    height: number;
}
/** [teros local patch] Colour page renders for vision models (see README). */
declare function renderPdfPages(pdfBuf: Buffer, options?: {
    /** 1-indexed pages, or 'all' (default) */
    pages?: number[] | 'all';
    /** Render resolution. Default 150. */
    dpi?: number;
    /** Max pages rendered per call. Default 10. */
    maxPages?: number;
}): Promise<{
    pages: RenderedPage[];
    totalPages: number;
    /** Requested pages not rendered because of maxPages */
    omitted: number;
}>;
/** [teros local patch] Orientation for vision renders (see README). */
declare function createOrientationDetector(options?: {
    languages?: OcrLanguage[];
    cachePath?: string;
}): Promise<{
    /** Clockwise degrees to apply so the page reads upright (0 = leave as is). */
    detect(png: Buffer): Promise<0 | 90 | 180 | 270>;
    dispose(): Promise<void>;
}>;
declare function formatResult(result: OcrResult, format: 'text' | 'json' | 'markdown'): string;

export { type InputType, OcrError, type OcrLanguage, type OcrOptions, type OcrResult, type OcrWord, type OutputFormat, type PageResult, type PageSource, type PreprocessOptions, createOrientationDetector, detectInputType, extractText, formatResult, renderPdfPages, type RenderedPage, toJson, toMarkdown, toText };
