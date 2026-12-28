import { DeltaApiClient } from './api-client';
import type { ApiCredentials, DeltaApiEnvelope, DeltaPosition } from '@shared/types';

export async function getPosition(
  client: DeltaApiClient,
  credentials: ApiCredentials,
  productId: number,
): Promise<DeltaPosition> {
  const response = await client.request<DeltaApiEnvelope<DeltaPosition>>({
    path: `/v2/positions?product_id=${productId}`,
    apiKey: credentials.apiKey,
    apiSecret: credentials.apiSecret,
  });
  return response.result;
}

export async function getOpenPositions(
  client: DeltaApiClient,
  credentials: ApiCredentials,
): Promise<DeltaPosition[]> {
  const response = await client.request<DeltaApiEnvelope<DeltaPosition[]>>({
    path: '/v2/positions/margined',
    apiKey: credentials.apiKey,
    apiSecret: credentials.apiSecret,
  });
  return response.result ?? [];
}
