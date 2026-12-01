/**
 * Supabase Auth integration.
 *
 * The platform keeps its own hardened JWT session flow (rotating refresh
 * tokens, Argon2id password hashes) as the primary scheme. Supabase Auth is
 * supported as an *alternative identity source*: when SUPABASE_URL and
 * SUPABASE_ANON_KEY are configured, a bearer token that is not one of our own
 * access tokens is verified against Supabase, and the matching local user is
 * resolved by email.
 *
 * This lets the same backend serve a Next.js/mobile client that signs users in
 * through Supabase, without forking the authorization model.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
// Side-effect import: installs globalThis.WebSocket on Node 20 (ESM order matters).
import './web-socket-compat.ts';
import type { IdentityVerifierPort } from '../application/ports.ts';
import { logger } from './logger.ts';

export class SupabaseAuthVerifier implements IdentityVerifierPort {
  readonly enabled = true;
  private readonly client: SupabaseClient;

  constructor(
    supabaseUrl: string,
    private readonly anonKey: string,
  ) {
    this.client = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async verify(token: string): Promise<{ externalId: string; email?: string } | null> {
    try {
      const { data, error } = await this.client.auth.getUser(token);
      if (error || !data.user) return null;
      return { externalId: data.user.id, email: data.user.email ?? undefined };
    } catch (err) {
      logger.warn('supabase.auth_verify_failed', { error: (err as Error).message });
      return null;
    }
  }
}

/** Used when Supabase Auth is not configured. */
export class DisabledIdentityVerifier implements IdentityVerifierPort {
  readonly enabled = false;
  async verify(): Promise<null> {
    return null;
  }
}

export function createIdentityVerifier(opts: {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
}): IdentityVerifierPort {
  if (opts.supabaseUrl && opts.supabaseAnonKey) {
    logger.info('supabase.auth_enabled', { note: 'Supabase-issued tokens will be accepted' });
    return new SupabaseAuthVerifier(opts.supabaseUrl, opts.supabaseAnonKey);
  }
  return new DisabledIdentityVerifier();
}
