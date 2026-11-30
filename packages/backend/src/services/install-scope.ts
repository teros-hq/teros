export const INSTALL_LABEL = 'ai.teros.install';

const DEFAULT_NAME = 'teros';
const VALID_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;

export function installName(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.TEROS_INSTALL ?? '').trim();
  if (!raw) return null;
  if (!VALID_NAME.test(raw)) {
    throw new Error(
      `TEROS_INSTALL="${raw}" is not a valid install name: lowercase letters, digits, "-" and "_", starting with a letter or digit`,
    );
  }
  return raw;
}

export function installLabels(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const name = installName(env);
  return name ? { [INSTALL_LABEL]: name } : {};
}

export function installLabelArgs(env: NodeJS.ProcessEnv = process.env): string[] {
  return Object.entries(installLabels(env)).flatMap(([k, v]) => ['--label', `${k}=${v}`]);
}

export function networkNamespace(env: NodeJS.ProcessEnv = process.env): string {
  return installName(env) ?? DEFAULT_NAME;
}

export function appContainerPrefix(env: NodeJS.ProcessEnv = process.env): string {
  const name = installName(env);
  return name && name !== DEFAULT_NAME ? `${name}-` : '';
}

export function scopedServiceName(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const install = installName(env);
  if (!install || install === DEFAULT_NAME) return name;
  return name.startsWith(`${DEFAULT_NAME}-`) ? `${install}-${name.slice(DEFAULT_NAME.length + 1)}` : `${install}-${name}`;
}

const RUNTIME_REPO = /^teros\/(mca-runtime[a-z0-9-]*)(:[^/]+)?$/;

export function runtimeImageRef(image: string, env: NodeJS.ProcessEnv = process.env): string {
  const install = installName(env);
  if (!install || install === DEFAULT_NAME) return image;
  const match = RUNTIME_REPO.exec(image);
  if (!match) return image;
  return `${install}/${match[1]}${match[2] ?? ''}`;
}
