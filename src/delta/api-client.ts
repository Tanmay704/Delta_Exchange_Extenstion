import { DEFAULT_REST_URL } from '@shared/constants';
import { signRequest } from './authentication';

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  body?: unknown;
  apiKey?: string;
  apiSecret?: string;
}

export class DeltaApiClient {
  constructor(private readonly baseUrl = DEFAULT_REST_URL) {}

  async request<T>(options: RequestOptions): Promise<T> {
    const method = options.method ?? 'GET';
    const payload = options.body === undefined ? '' : JSON.stringify(options.body);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };

    if (options.apiKey && options.apiSecret) {
      headers['api-key'] = options.apiKey;
      headers.timestamp = timestamp;
      headers.signature = await signRequest(
        options.apiSecret,
        `${method}${timestamp}${options.path}${payload}`,
      );
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${this.baseUrl}${options.path}`, {
        method,
        headers,
        body: payload || undefined,
        cache: 'no-store',
        signal: controller.signal,
      });
      text = await response.text();
    } catch (error) {
      if (controller.signal.aborted) throw new Error(`Delta API request timed out after 12 seconds (${method} ${options.path}). Check Delta and refresh before retrying.`);
      throw error;
    } finally {
      clearTimeout(timeout);
    }

    let data: unknown;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(`Delta returned invalid JSON (HTTP ${response.status}).`);
    }

    if (!response.ok) {
      throw new Error(`Delta API HTTP ${response.status}: ${JSON.stringify(data)}`);
    }

    if (data && typeof data === 'object' && 'success' in data && (data as {success:boolean}).success === false) {
      const error = (data as {error?: {code?: string; context?: unknown}}).error;
      throw new Error(`Delta API error: ${error?.code ?? JSON.stringify(error ?? data)}`);
    }

    return data as T;
  }
}
