import { dbErrorResponse } from '@/lib/db/diagnose';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createDeployment,
  updateDeploymentStatus,
  getDeploymentByMarket,
  getDeployment,
  resetDeployment,
} from '@/lib/db';
import { getDesign } from '@/lib/db';
import { WalletAddressSchema } from '@/domain/schemas';
import { accountExists, canRetry, findPool, isDeploymentAllowed } from '@/services/meteora/chain';

const CreateDeploymentSchema = z.object({
  designId: z.string().min(1),
  walletAddress: WalletAddressSchema,
});

/**
 * POST /api/markets/:id/deploy
 *
 * Creates a new deployment record, or recycles an existing failed/not_started
 * record so the client can retry without accumulating stale rows.
 *
 * Rules:
 * - 'confirmed'                                  → 409 (already deployed)
 * - 'preparing' / 'awaiting_signature' / 'submitted' → 409 (in progress)
 * - 'failed' / 'not_started'                     → reset and return fresh record
 * - no existing record                           → insert new record
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body: unknown = await req.json();
    const parsed = CreateDeploymentSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid deployment parameters', issues: parsed.error.issues },
        { status: 400 }
      );
    }

    if (!isDeploymentAllowed()) {
      return NextResponse.json({ error: 'Mainnet deployment is not enabled.' }, { status: 403 });
    }
    const design = await getDesign(parsed.data.designId);
    if (!design || design.marketBriefId !== id) {
      return NextResponse.json({ error: 'Design not found for this market' }, { status: 404 });
    }

    const existing = await getDeploymentByMarket(id);
    if (existing) {
      if (existing.status === 'confirmed') {
        return NextResponse.json({ error: 'This market has already been deployed on-chain.' }, { status: 409 });
      }
      const config = existing.configAddress;
      const hasConfig = !!config && (await accountExists(config));
      // If an earlier attempt did create the pool, record it instead of minting a second token.
      const pool = hasConfig ? await findPool(config!, existing.walletAddress) : null;
      if (pool) {
        await updateDeploymentStatus(existing.id, 'confirmed', { poolAddress: pool });
        return NextResponse.json({ error: 'The earlier attempt succeeded. Reload this page.' }, { status: 409 });
      }
      if (!canRetry(existing)) {
        return NextResponse.json(
          { error: 'An earlier attempt may still be processing. Try again in a few minutes.' },
          { status: 409 }
        );
      }
      // Reuse a config that is already on-chain so its rent is not paid twice.
      const resume = hasConfig
        && existing.designId === parsed.data.designId
        && existing.walletAddress === parsed.data.walletAddress;
      await resetDeployment(existing.id, { ...parsed.data, configAddress: resume ? config! : null });
      return NextResponse.json({ deployment: await getDeployment(existing.id) }, { status: 200 });
    }

    const deployment = await createDeployment({
      marketId: id,
      designId: parsed.data.designId,
      walletAddress: parsed.data.walletAddress,
    });
    return NextResponse.json({ deployment }, { status: 201 });
  } catch (err) {
    return dbErrorResponse(err, 'Failed to initiate deployment', 'POST /api/markets/:id/deploy');
  }
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const deployment = await getDeploymentByMarket(id);
    return NextResponse.json({ deployment });
  } catch (err) {
    return dbErrorResponse(err, 'Failed to fetch deployment', 'GET /api/markets/:id/deploy');
  }
}

const UpdateDeploymentSchema = z.object({
  deploymentId: z.string(),
  walletAddress: WalletAddressSchema,
  status: z.enum(['preparing', 'awaiting_signature', 'submitted', 'confirmed', 'failed']),
  signature: z.string().max(100).optional(),
  errorMessage: z.string().max(500).optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const parsed = UpdateDeploymentSchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid update parameters' }, { status: 400 });
    }
    const { deploymentId, walletAddress, status, signature, errorMessage } = parsed.data;

    const current = await getDeployment(deploymentId);
    if (!current || current.marketId !== id || current.walletAddress !== walletAddress) {
      return NextResponse.json({ error: 'Deployment not found' }, { status: 404 });
    }
    if (current.status === 'confirmed') return NextResponse.json({ deployment: current });

    // Addresses come from the server and the chain, never from the client.
    let poolAddress: string | undefined;
    if (status === 'confirmed') {
      const pool = current.configAddress
        ? await findPool(current.configAddress, current.walletAddress)
        : null;
      if (!pool) {
        return NextResponse.json({ error: 'No pool found on-chain yet.' }, { status: 409 });
      }
      poolAddress = pool;
    }

    await updateDeploymentStatus(deploymentId, status, {
      poolAddress,
      transactionSignature: signature,
      errorMessage,
    });
    return NextResponse.json({ deployment: await getDeployment(deploymentId) });
  } catch (err) {
    return dbErrorResponse(err, 'Failed to update deployment', 'PATCH /api/markets/:id/deploy');
  }
}
