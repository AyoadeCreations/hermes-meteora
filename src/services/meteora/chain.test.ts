import { afterEach, describe, expect, it } from 'vitest';
import { canRetry, getNetwork, isDeploymentAllowed, STALE_AFTER_MS } from './chain';
import type { Deployment } from '@/domain/types';

afterEach(() => {
  delete process.env.NEXT_PUBLIC_SOLANA_NETWORK;
  delete process.env.ENABLE_MAINNET_DEPLOY;
});

describe('network gate', () => {
  it('defaults to devnet and blocks mainnet without an explicit opt-in', () => {
    expect(getNetwork()).toBe('devnet');
    expect(isDeploymentAllowed()).toBe(true);
    process.env.NEXT_PUBLIC_SOLANA_NETWORK = 'mainnet-beta';
    expect(isDeploymentAllowed()).toBe(false);
    process.env.ENABLE_MAINNET_DEPLOY = 'true';
    expect(isDeploymentAllowed()).toBe(true);
  });
});

describe('canRetry', () => {
  const now = Date.now();
  const d = { status: 'submitted', updatedAt: new Date(now).toISOString() } as Deployment;

  it('waits while a sent transaction could still land', () => {
    expect(canRetry(d, now)).toBe(false);
    expect(canRetry({ ...d, status: 'failed', errorMessage: 'block height exceeded' }, now)).toBe(false);
    expect(canRetry(d, now + STALE_AFTER_MS + 1)).toBe(true);
  });

  it('allows an immediate retry after a wallet rejection, never after confirmation', () => {
    expect(canRetry({ ...d, status: 'failed', errorMessage: 'User rejected the request.' }, now)).toBe(true);
    expect(canRetry({ ...d, status: 'confirmed' }, now + STALE_AFTER_MS + 1)).toBe(false);
  });
});
