/**
 * Object storage adapters.
 *
 *   Supabase Storage  — used when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set
 *   Local disk        — default for development and offline use
 *
 * The application depends on ObjectStoragePort, so switching backends is a
 * composition-root decision only.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
// Side-effect import: installs globalThis.WebSocket on Node 20 (ESM order matters).
import './web-socket-compat.ts';
import type { ObjectStoragePort } from '../application/ports.ts';
import { logger } from './logger.ts';

// ── Local disk ───────────────────────────────────────────────────────
export class LocalStorage implements ObjectStoragePort {
  readonly kind = 'local' as const;
  constructor(
    private readonly rootDir: string,
    private readonly publicBaseUrl: string,
  ) {
    fs.mkdirSync(rootDir, { recursive: true });
  }

  /** Keys are validated so a traversal attempt cannot escape the root. */
  private resolve(key: string): string {
    const safe = key.replace(/\.\./g, '').replace(/^\/+/, '');
    const full = path.join(this.rootDir, safe);
    if (!full.startsWith(path.resolve(this.rootDir))) {
      throw new Error('Invalid storage key');
    }
    return full;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const full = this.resolve(key);
    await fs.promises.mkdir(path.dirname(full), { recursive: true });
    await fs.promises.writeFile(full, data);
  }

  async get(key: string): Promise<Buffer> {
    return fs.promises.readFile(this.resolve(key));
  }

  async delete(key: string): Promise<void> {
    try {
      await fs.promises.unlink(this.resolve(key));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  exists(key: string): boolean {
    try {
      return fs.existsSync(this.resolve(key));
    } catch {
      return false;
    }
  }

  signedUrl(key: string, _ttlSeconds: number): string {
    return `${this.publicBaseUrl}/api/attachments/${encodeURIComponent(key)}/content`;
  }
}

// ── Supabase Storage ─────────────────────────────────────────────────
export class SupabaseStorage implements ObjectStoragePort {
  readonly kind = 'supabase' as const;
  private readonly client: SupabaseClient;

  constructor(
    supabaseUrl: string,
    serviceRoleKey: string,
    private readonly bucket: string,
    private readonly signedUrlTtl = 3600,
  ) {
    this.client = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  /** Supabase keys must be bare object paths inside the bucket. */
  private normalise(key: string): string {
    return key.replace(/^\/+/, '').replace(/\.\./g, '');
  }

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    const objectKey = this.normalise(key);
    const { error } = await this.client.storage
      .from(this.bucket)
      .upload(objectKey, data, { contentType, upsert: true });
    if (error) throw new Error(`Supabase Storage upload failed: ${error.message}`);
  }

  async get(key: string): Promise<Buffer> {
    const { data, error } = await this.client.storage.from(this.bucket).download(this.normalise(key));
    if (error || !data) {
      throw new Error(`Supabase Storage download failed: ${error?.message ?? 'no data'}`);
    }
    return Buffer.from(await data.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const { error } = await this.client.storage.from(this.bucket).remove([this.normalise(key)]);
    if (error) logger.warn('storage.supabase_delete_failed', { key, error: error.message });
  }

  exists(): boolean {
    // Supabase has no cheap synchronous existence check; the DB row is the
    // source of truth for whether an object should be there.
    return true;
  }

  signedUrl(key: string, _ttlSeconds: number): string {
    // The port is synchronous; callers that can await should use
    // createSignedUrl() below for a time-limited URL.
    return this.client.storage.from(this.bucket).getPublicUrl(this.normalise(key)).data.publicUrl;
  }

  /** Async variant used by the attachment presenter. */
  async createSignedUrl(key: string, ttlSeconds = this.signedUrlTtl): Promise<string> {
    const { data, error } = await this.client.storage
      .from(this.bucket)
      .createSignedUrl(this.normalise(key), ttlSeconds);
    if (error || !data) return this.signedUrl(key, ttlSeconds);
    return data.signedUrl;
  }

  /** Creates the bucket on first boot if it does not exist yet. */
  async ensureBucket(): Promise<void> {
    try {
      const { data } = await this.client.storage.getBucket(this.bucket);
      if (data) return;
    } catch {
      /* fall through to create */
    }
    const { error } = await this.client.storage.createBucket(this.bucket, { public: false });
    if (error && !/already exists/i.test(error.message)) {
      logger.warn('storage.bucket_create_failed', { bucket: this.bucket, error: error.message });
    } else {
      logger.info('storage.bucket_ready', { bucket: this.bucket });
    }
  }
}

export type StorageAdapter = LocalStorage | SupabaseStorage;

export interface StorageOptions {
  supabaseUrl?: string;
  supabaseServiceKey?: string;
  supabaseBucket?: string;
  localDir: string;
  publicBaseUrl: string;
}

export async function createStorage(opts: StorageOptions): Promise<StorageAdapter> {
  if (opts.supabaseUrl && opts.supabaseServiceKey) {
    const adapter = new SupabaseStorage(
      opts.supabaseUrl,
      opts.supabaseServiceKey,
      opts.supabaseBucket ?? 'chat-attachments',
    );
    await adapter.ensureBucket();
    logger.info('storage.supabase_connected', {
      bucket: opts.supabaseBucket ?? 'chat-attachments',
    });
    return adapter;
  }

  logger.info('storage.local_backend', { dir: opts.localDir });
  return new LocalStorage(opts.localDir, opts.publicBaseUrl);
}

/** Deterministic content hash used for dedupe and integrity display. */
export function checksumOf(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}
