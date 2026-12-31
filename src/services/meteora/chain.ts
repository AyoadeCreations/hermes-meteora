/**
 * Server-side network settings, on-chain lookups and retry rules.
 * Request bodies never choose the network or declare success.
 */
import type { Deployment, SolanaNetwork } from '@/domain/types';

export function getNetwork(): SolanaNetwork {
  return process.env.NEXT_PUBLIC_SOLANA_NETWORK === 'mainnet-beta' ? 'mainnet-beta' : 'devnet';
}

export function getRpcUrl(): string {
  return getNetwork() === 'mainnet-beta'
    ? (process.env.NEXT_PUBLIC_SOLANA_RPC_MAINNET ?? 'https://api.mainnet-beta.solana.com')
    : (process.env.NEXT_PUBLIC_SOLANA_RPC_DEVNET ?? 'https://api.devnet.solana.com');
}

/** Mainnet transactions are built only when the operator opts in. */
export function isDeploymentAllowed(): boolean {
  return getNetwork() === 'devnet' || process.env.ENABLE_MAINNET_DEPLOY === 'true';
}

async function connect() {
  const { Connection } = await import('@solana/web3.js');
  return new Connection(getRpcUrl(), 'confirmed');
}

export async function accountExists(address: string): Promise<boolean> {
  const { PublicKey } = await import('@solana/web3.js');
  return (await (await connect()).getAccountInfo(new PublicKey(address))) !== null;
}

/** The pool this wallet created from a config, if any. Throws if the RPC cannot answer. */
export async function findPool(configAddress: string, wallet: string): Promise<string | null> {
  const { DynamicBondingCurveClient } = await import('@meteora-ag/dynamic-bonding-curve-sdk');
  const client = DynamicBondingCurveClient.create(await connect(), 'confirmed');
  const pools = await client.state.getPoolsByConfig(configAddress);
  const mine = pools.find((p) => p.account.poolState.creator.toString() === wallet);
  return mine ? mine.publicKey.toString() : null;
}

/** A blockhash lasts about 60–90 s; after this an unlanded transaction cannot execute. */
export const STALE_AFTER_MS = 150_000;

/** May a new transaction be offered? Call only after checking no pool exists. */
export function canRetry(d: Deployment, now = Date.now()): boolean {
  if (d.status === 'confirmed') return false;
  if (d.status === 'not_started') return true;
  if (d.status === 'failed' && /user rejected|rejected the request/i.test(d.errorMessage ?? '')) return true;
  return now - Date.parse(d.updatedAt) > STALE_AFTER_MS;
}
