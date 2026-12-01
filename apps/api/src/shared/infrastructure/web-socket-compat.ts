/**
 * WebSocket compatibility shim for `@supabase/supabase-js`.
 *
 * Supabase's client constructs a RealtimeClient eagerly, which requires a
 * global `WebSocket`. Node 22+ ships one; Node 20 does not, and the client
 * throws at construction time:
 *
 *   Error: Node.js 20 detected without native WebSocket support.
 *
 * Rather than forcing a newer Node runtime, this module installs the `ws`
 * package (a transitive dependency of @supabase/supabase-js, always present)
 * as `globalThis.WebSocket`. On Node 22+ the native implementation is left
 * untouched.
 *
 * Import this module for its side effect *before* any Supabase client is
 * created:
 *
 *   import './web-socket-compat.ts';
 *   const client = createClient(url, key);
 *
 * The project is ESM, so this uses a static import rather than require().
 */
import ws from 'ws';

const g = globalThis as { WebSocket?: unknown };

if (typeof g.WebSocket === 'undefined') {
  // `ws` exports both named and default shapes depending on the interop path.
  const Ctor =
    (ws as unknown as { WebSocket?: unknown }).WebSocket ??
    (ws as unknown as { default?: unknown }).default ??
    ws;
  g.WebSocket = Ctor;
}
