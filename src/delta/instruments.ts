import { DeltaApiClient } from './api-client';
import type { ApiCredentials, DeltaApiEnvelope, DeltaProduct } from '@shared/types';

export async function getProductBySymbol(
  client: DeltaApiClient,
  credentials: ApiCredentials,
  symbol: string,
): Promise<DeltaProduct> {
  const response = await client.request<DeltaApiEnvelope<DeltaProduct[]>>({
    path: `/v2/products?contract_types=perpetual_futures`,
    apiKey: credentials.apiKey,
    apiSecret: credentials.apiSecret,
  });
  const product = (response.result ?? []).find((item) => item.symbol === symbol);
  if (!product) throw new Error(`Delta product ${symbol} was not found.`);
  return product;
}
