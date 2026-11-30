import { describe, expect, test } from 'bun:test';
import { isNetworkPullMessage, parseMemoryUsage, PullProgressTracker, runArgs, splitImageRef } from './docker-engine';

describe('docker engine helpers', () => {
  test('a digest-pinned reference is pulled by name and digest', () => {
    expect(splitImageRef('ghcr.io/speaches-ai/speaches@sha256:21e3')).toEqual({
      fromImage: 'ghcr.io/speaches-ai/speaches',
      tag: 'sha256:21e3',
    });
    expect(splitImageRef('localhost:5000/x:1.2')).toEqual({ fromImage: 'localhost:5000/x', tag: '1.2' });
    expect(splitImageRef('mongo')).toEqual({ fromImage: 'mongo', tag: 'latest' });
  });

  test('pull progress adds the bytes of every layer, finished layers count whole', () => {
    const t = new PullProgressTracker();
    t.update({ status: 'Pulling fs layer', id: 'a', progressDetail: {} });
    t.update({ status: 'Downloading', id: 'a', progressDetail: { current: 30, total: 100 } });
    expect(t.update({ status: 'Downloading', id: 'b', progressDetail: { current: 5, total: 50 } })).toEqual({
      doneBytes: 35,
      layersTotalBytes: 150,
    });
    expect(t.update({ status: 'Download complete', id: 'a', progressDetail: {} })).toEqual({
      doneBytes: 105,
      layersTotalBytes: 150,
    });
    expect(t.update({ status: 'Digest: sha256:x' })).toBeNull();
  });

  test('registry network failures are told apart from refusals', () => {
    expect(isNetworkPullMessage('Get "https://ghcr.io/v2/": dial tcp: lookup ghcr.io: no such host')).toBe(true);
    expect(isNetworkPullMessage('manifest unknown')).toBe(false);
    expect(isNetworkPullMessage('denied: requested access to the resource is denied')).toBe(false);
  });

  test('memory from docker stats', () => {
    expect(parseMemoryUsage('635MiB / 15.66GiB')).toBe(635 * 1024 * 1024);
    expect(parseMemoryUsage('1.2GiB / 15GiB')).toBe(Math.round(1.2 * 1024 ** 3));
    expect(parseMemoryUsage('--')).toBeNull();
  });

  test('run arguments keep the key out of the command line', () => {
    const args = runArgs({
      name: 'teros-svc-whisper',
      image: 'img@sha256:1',
      labels: { 'ai.teros.local-service': 'whisper' },
      envFile: '/data/services/whisper/service.env',
      mounts: [{ source: '/data/services/whisper/data', target: '/models', readOnly: true }],
      memoryBytes: 2 * 1024 * 1024 * 1024,
      network: 'teros_teros-network',
      restart: 'unless-stopped',
    });
    expect(args).toEqual([
      'run', '-d', '--name', 'teros-svc-whisper', '--restart', 'unless-stopped',
      '--label', 'ai.teros.local-service=whisper',
      '--env-file', '/data/services/whisper/service.env',
      '-v', '/data/services/whisper/data:/models:ro',
      '--memory', '2048m',
      '--network', 'teros_teros-network',
      'img@sha256:1',
    ]);
  });
});
