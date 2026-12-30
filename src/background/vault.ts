import type { Env } from '@shared/types';
import { STORAGE } from '@shared/constants';
import type { KV } from '../engine/exchange';
import type { Credentials } from './rest';

interface Sealed { v: 1; salt: string; iv: string; data: string; iter: number }

const ITER = 310_000;
const b64 = (u: Uint8Array): string => btoa(String.fromCharCode(...u));
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iter: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/**
 * API credentials encrypted at rest (AES-GCM, key from a passphrase via PBKDF2).
 * The decrypted copy lives only in session storage, which is memory-only and cleared when the browser closes.
 */
export class Vault {
  constructor(private persistent: KV, private session: KV) {}

  async save(env: Env, creds: Credentials, passphrase: string): Promise<void> {
    if (passphrase.length < 8) throw new Error('Passphrase must be at least 8 characters.');
    if (!creds.apiKey || !creds.apiSecret) throw new Error('API key and secret are required.');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(passphrase, salt, ITER);
    const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(creds))));
    const sealed: Sealed = { v: 1, salt: b64(salt), iv: b64(iv), data: b64(data), iter: ITER };
    await this.persistent.set(`${STORAGE.VAULT}.${env}`, sealed);
    await this.session.set(`${STORAGE.SESSION_CREDS}.${env}`, creds);
  }

  async has(env: Env): Promise<boolean> {
    return (await this.persistent.get(`${STORAGE.VAULT}.${env}`)) !== undefined;
  }

  async unlock(env: Env, passphrase: string): Promise<Credentials> {
    const sealed = await this.persistent.get<Sealed>(`${STORAGE.VAULT}.${env}`);
    if (!sealed) throw new Error(`No ${env} credentials saved.`);
    try {
      const key = await deriveKey(passphrase, unb64(sealed.salt), sealed.iter);
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(sealed.iv) }, key, unb64(sealed.data));
      const creds = JSON.parse(new TextDecoder().decode(plain)) as Credentials;
      await this.session.set(`${STORAGE.SESSION_CREDS}.${env}`, creds);
      return creds;
    } catch {
      throw new Error('Wrong passphrase.');
    }
  }

  async session_get(env: Env): Promise<Credentials | null> {
    return (await this.session.get<Credentials>(`${STORAGE.SESSION_CREDS}.${env}`)) ?? null;
  }

  async lock(): Promise<void> {
    for (const env of ['demo', 'live'] as const) await this.session.set(`${STORAGE.SESSION_CREDS}.${env}`, null);
  }

  async remove(env: Env): Promise<void> {
    await this.persistent.set(`${STORAGE.VAULT}.${env}`, undefined);
    await this.session.set(`${STORAGE.SESSION_CREDS}.${env}`, null);
  }
}
