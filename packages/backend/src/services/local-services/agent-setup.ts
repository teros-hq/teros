import { resolveTerosEdition } from '@teros/shared';
import { join, resolve } from 'path';
import { installLabels, scopedServiceName } from '../install-scope';
import { TEROS_INTERNAL_NETWORK } from '../mca-network-policy';
import { LOCAL_SERVICES } from './catalog';
import { createDockerEngine, type DockerEngine } from './docker-engine';
import { LocalServiceRunner } from './runner';

export function localServicesRoot(env: NodeJS.ProcessEnv): string | null {
  if (env.LOCAL_SERVICES_PATH) return resolve(env.LOCAL_SERVICES_PATH);
  if (env.VOLUMES_BASE_PATH) return join(resolve(env.VOLUMES_BASE_PATH), 'services');
  return null;
}

export function createLocalServiceRunners(
  env: NodeJS.ProcessEnv,
  engine: DockerEngine = createDockerEngine(),
): Record<string, LocalServiceRunner> | undefined {
  if (resolveTerosEdition(env.TEROS_EDITION) === 'cloud') return undefined;
  const root = localServicesRoot(env);
  if (!root) return undefined;
  const network = env.BACKEND_CONTAINER_NAME ? TEROS_INTERNAL_NETWORK : null;
  return Object.fromEntries(
    Object.values(LOCAL_SERVICES).map((spec) => [
      spec.id,
      new LocalServiceRunner({
        spec: { ...spec, containerName: scopedServiceName(spec.containerName, env) },
        root,
        engine,
        network,
        labels: installLabels(env),
      }),
    ]),
  );
}
