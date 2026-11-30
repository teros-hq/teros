import type { LocalServiceArch, LocalServiceHost } from '@teros/shared';

export interface LocalServiceDownload {
  path: string;
  url: string;
  sha256: string;
  bytes: number;
}

export interface LocalServiceInlineFile {
  path: string;
  content: string;
}

export type LocalServiceFile = LocalServiceDownload | LocalServiceInlineFile;

export interface LocalServiceImage {
  ref: string;
  downloadBytes: number;
  diskBytes: number;
}

export interface LocalServiceVariantSpec {
  id: string;
  model: string;
  files: LocalServiceFile[];
  memoryBytes: number;
  memoryLimitBytes: number;
  secondsPerNote?: number;
}

export interface LocalServiceSpec {
  id: string;
  containerName: string;
  images: Partial<Record<LocalServiceArch, LocalServiceImage>>;
  containerPort: number;
  loopbackPort: number;
  mountPath: string;
  env: Record<string, string>;
  apiKeyEnv?: string;
  healthPath: string;
  apiPath: string;
  startTimeoutMs: number;
  variants: LocalServiceVariantSpec[];
  defaultVariant(host: Pick<LocalServiceHost, 'cpus' | 'memoryTotalBytes'>): string;
}

const MB = 1_000_000;
const GB = 1_000_000_000;

const SPEACHES_IMAGE = 'ghcr.io/speaches-ai/speaches@sha256:21e3df06d842fb7802ab470dd77c25f0e8c0d22950e8d8c6ae886e851af53ef8';

function hfModel(repo: string, revision: string, files: Array<[string, number, string]>): LocalServiceFile[] {
  const dir = `hub/models--${repo.replace('/', '--')}`;
  return [
    { path: `${dir}/refs/main`, content: revision },
    ...files.map(([name, bytes, sha256]) => ({
      path: `${dir}/snapshots/${revision}/${name}`,
      url: `https://huggingface.co/${repo}/resolve/${revision}/${name}`,
      bytes,
      sha256,
    })),
  ];
}

const SHARED_TOKENIZER: Array<[string, number, string]> = [
  ['tokenizer.json', 2203239, 'fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab'],
  ['vocabulary.txt', 459861, '34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913'],
];

export const WHISPER_SERVICE: LocalServiceSpec = {
  id: 'whisper',
  containerName: 'teros-svc-whisper',
  images: {
    arm64: { ref: SPEACHES_IMAGE, downloadBytes: 541841230, diskBytes: 2208380562 },
    amd64: { ref: SPEACHES_IMAGE, downloadBytes: 852434223, diskBytes: 3400 * MB },
  },
  containerPort: 10013,
  loopbackPort: 10031,
  mountPath: '/home/ubuntu/.cache/huggingface',
  env: {
    HF_HUB_OFFLINE: '1',
    WHISPER__COMPUTE_TYPE: 'int8',
    ENABLE_UI: 'false',
    DO_NOT_TRACK: '1',
    UVICORN_PORT: '10013',
  },
  apiKeyEnv: 'API_KEY',
  healthPath: '/health',
  apiPath: '/v1',
  startTimeoutMs: 120_000,
  variants: [
    {
      id: 'small',
      model: 'Systran/faster-whisper-small',
      files: hfModel('Systran/faster-whisper-small', '536b0662742c02347bc0e980a01041f333bce120', [
        ['README.md', 1998, '329373481008c7c38654aff8ecdcf0163c211557cc7ba8e2ef6f2f84b4f75ec8'],
        ['config.json', 2370, 'b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828'],
        ['model.bin', 483546902, '3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671'],
        ...SHARED_TOKENIZER,
      ]),
      memoryBytes: 700 * MB,
      memoryLimitBytes: 2 * GB,
      secondsPerNote: 3,
    },
    {
      id: 'medium',
      model: 'Systran/faster-whisper-medium',
      files: hfModel('Systran/faster-whisper-medium', '08e178d48790749d25932bbc082711ddcfdfbc4f', [
        ['README.md', 2005, 'a30144a6232423e5e4e9e17952b5a543a506dc0cb9de02fd9d875d7ec40fef83'],
        ['config.json', 2257, '3622a2ddc41ec0e0fd4e68c13c6830f03b90c38d89aaad184de02c8c642cf807'],
        ['model.bin', 1527906378, '9b45e1009dcc4ab601eff815b61d80e60ce3fd8c74c1a14f4a282258286b51ae'],
        ...SHARED_TOKENIZER,
      ]),
      memoryBytes: 2 * GB,
      memoryLimitBytes: 4 * GB,
      secondsPerNote: 11,
    },
  ],
  defaultVariant(host) {
    return host.cpus >= 12 && host.memoryTotalBytes >= 31 * GB ? 'medium' : 'small';
  },
};

export const LOCAL_SERVICES: Record<string, LocalServiceSpec> = {
  [WHISPER_SERVICE.id]: WHISPER_SERVICE,
};

export function localServiceSpec(id: string): LocalServiceSpec | null {
  return Object.prototype.hasOwnProperty.call(LOCAL_SERVICES, id) ? LOCAL_SERVICES[id] : null;
}

export function variantOf(spec: LocalServiceSpec, id: string | undefined): LocalServiceVariantSpec | null {
  return spec.variants.find((v) => v.id === id) ?? null;
}

export function isDownload(file: LocalServiceFile): file is LocalServiceDownload {
  return 'url' in file;
}

export function variantDownloadBytes(variant: LocalServiceVariantSpec): number {
  return variant.files.filter(isDownload).reduce((sum, f) => sum + f.bytes, 0);
}

export function normalizeArch(raw: string): LocalServiceArch | null {
  const a = raw.trim().toLowerCase();
  if (a === 'x86_64' || a === 'amd64') return 'amd64';
  if (a === 'aarch64' || a === 'arm64') return 'arm64';
  return null;
}
