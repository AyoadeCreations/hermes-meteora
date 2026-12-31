import { dbErrorResponse } from '@/lib/db/diagnose';
import { NextRequest, NextResponse } from 'next/server';
import { getObservations, saveObservation } from '@/lib/db';
import { z } from 'zod';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    // Nothing records real observations yet, so stored rows are not served as live data.
    const observations = process.env.OBSERVATION_INGEST_TOKEN ? await getObservations(id, 500) : [];
    return NextResponse.json({ observations });
  } catch (err) {
    return dbErrorResponse(err, 'Failed to fetch observations', 'GET /api/markets/:id/observations');
  }
}

const ObservationSchema = z.object({
  price: z.number().nonnegative(),
  quoteReserve: z.number().nonnegative(),
  volume24h: z.number().nonnegative().default(0),
  traders: z.number().int().nonnegative().default(0),
  buyVolume: z.number().nonnegative().default(0),
  sellVolume: z.number().nonnegative().default(0),
  graduationProgress: z.number().min(0).max(100).default(0),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const token = process.env.OBSERVATION_INGEST_TOKEN;
    if (!token || req.headers.get('authorization') !== `Bearer ${token}`) {
      return NextResponse.json({ error: 'Observation ingest is disabled' }, { status: 403 });
    }
    const { id } = await params;
    const body = (await req.json()) as unknown;
    const parsed = ObservationSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid observation data' }, { status: 400 });
    }

    await saveObservation({
      ...parsed.data,
      marketId: id,
      timestamp: new Date().toISOString(),
    });
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (err) {
    return dbErrorResponse(err, 'Failed to save observation', 'POST /api/markets/:id/observations');
  }
}
