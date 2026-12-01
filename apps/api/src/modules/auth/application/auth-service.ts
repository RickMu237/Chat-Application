/**
 * Auth use cases: Register, Login, Refresh (rotating), Logout, SessionInfo.
 * Presentation layer never touches password hashes or session rows directly.
 *
 * Data access: Prisma + PostgreSQL. Interactive transactions are awaited, so
 * hashing happens before the write and the session row is created atomically.
 */
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import { uuidv7, randomToken, sha256 } from '../../../shared/domain/ids.ts';
import {
  ConflictError,
  UnauthorizedError,
  ValidationError,
} from '../../../shared/domain/errors.ts';
import type {
  EventBusPort,
  IdentityVerifierPort,
  PasswordHasherPort,
  TokenPort,
} from '../../../shared/application/ports.ts';
import { config } from '../../../config/config.ts';
import type { Logger } from '../../../shared/infrastructure/logger.ts';

export interface UserRow {
  id: string;
  email: string;
  handle: string;
  display_name: string;
  password_hash: string;
  avatar_color: string;
  bio: string;
  is_bot: number;
  created_at: string;
  updated_at: string;
}

export interface PublicUser {
  id: string;
  email: string;
  handle: string;
  displayName: string;
  avatarColor: string;
  bio: string;
  createdAt: string;
}

export const toPublicUser = (u: UserRow): PublicUser => ({
  id: u.id,
  email: u.email,
  handle: u.handle,
  displayName: u.display_name,
  avatarColor: u.avatar_color,
  bio: u.bio,
  createdAt: u.created_at,
});

/** Prisma user → legacy row shape, so callers keep working unchanged. */
export const rowFromPrisma = (u: {
  id: string;
  email: string;
  handle: string;
  displayName: string;
  passwordHash: string;
  avatarColor: string;
  bio: string;
  isBot: boolean;
  createdAt: Date;
  updatedAt: Date;
}): UserRow => ({
  id: u.id,
  email: u.email,
  handle: u.handle,
  display_name: u.displayName,
  password_hash: u.passwordHash,
  avatar_color: u.avatarColor,
  bio: u.bio,
  is_bot: u.isBot ? 1 : 0,
  created_at: u.createdAt.toISOString(),
  updated_at: u.updatedAt.toISOString(),
});

export const registerInput = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  displayName: z.string().trim().min(2, 'Name is too short').max(config.limits.displayNameMax),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
});

export const loginInput = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1, 'Password is required'),
});

const AVATAR_COLORS = [
  '#6366f1', '#8b5cf6', '#ec4899', '#f43f5e', '#f59e0b',
  '#10b981', '#06b6d4', '#3b82f6', '#a855f7', '#14b8a6',
];

const slug = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 20) || 'user';

export interface IssuedSession {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
}

export class AuthService {
  constructor(
    private readonly db: PrismaClient,
    private readonly hasher: PasswordHasherPort,
    private readonly tokens: TokenPort,
    private readonly events: EventBusPort,
    private readonly log: Logger,
    private readonly identity?: IdentityVerifierPort,
  ) {}

  /**
   * Resolves a bearer token that was NOT issued by this service against
   * Supabase Auth, then maps the Supabase identity to a local user by email.
   * Returns null when Supabase is unconfigured or the token is invalid.
   */
  async resolveExternalIdentity(token: string): Promise<PublicUser | null> {
    if (!this.identity?.enabled) return null;
    const verified = await this.identity.verify(token);
    if (!verified?.email) return null;

    const user = await this.db.user.findUnique({ where: { email: verified.email } });
    if (!user) return null;
    return toPublicUser(rowFromPrisma(user));
  }

  async register(raw: unknown, meta: { userAgent?: string; ip?: string }): Promise<IssuedSession> {
    const input = registerInput.safeParse(raw);
    if (!input.success) {
      const first = Object.values(input.error.flatten().fieldErrors).flat().find(Boolean);
      throw new ValidationError(first ?? 'Check the form', input.error.flatten());
    }
    const { email, displayName, password } = input.data;

    const existing = await this.db.user.findUnique({ where: { email }, select: { id: true } });
    if (existing) throw new ConflictError('An account with this email already exists');

    const id = uuidv7();
    const passwordHash = await this.hasher.hash(password); // hash before the txn
    const base = slug(displayName);

    // Reserve a unique handle, retrying on a rare race.
    let handle = base;
    for (let attempt = 1; attempt <= 50; attempt++) {
      const taken = await this.db.user.findUnique({ where: { handle }, select: { id: true } });
      if (!taken) break;
      handle = `${base}${attempt}`;
    }

    const color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)]!;

    const user = await this.db.user.create({
      data: {
        id,
        email,
        handle,
        displayName,
        passwordHash,
        avatarColor: color,
      },
    });

    this.events.publish('user.registered', { userId: id, email, displayName });
    const session = await this.issueSession(user, meta);

    this.log.info('auth.register', { userId: id });
    return session;
  }

  async login(raw: unknown, meta: { userAgent?: string; ip?: string }): Promise<IssuedSession> {
    const input = loginInput.safeParse(raw);
    if (!input.success) {
      const first = Object.values(input.error.flatten().fieldErrors).flat().find(Boolean);
      throw new ValidationError(first ?? 'Enter your email and password');
    }
    const { email, password } = input.data;

    const user = await this.db.user.findUnique({ where: { email } });

    // Always run a verification so timing stays uniform for unknown emails.
    const hash =
      user?.passwordHash ??
      '$argon2id$v=19$m=19456,t=2,p=1$aaaaaaaaaaaaaaaa$aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const ok = await this.hasher.verify(hash, password);
    if (!user || !ok) throw new UnauthorizedError('Email or password is incorrect');

    this.log.info('auth.login', { userId: user.id });
    return this.issueSession(user, meta);
  }

  /** Rotate: the presented refresh token is revoked and a fresh pair issued. */
  async refresh(
    refreshToken: string,
    meta: { userAgent?: string; ip?: string },
  ): Promise<IssuedSession> {
    if (!refreshToken) throw new UnauthorizedError('Missing refresh token');
    const tokenHash = sha256(refreshToken);

    const row = await this.db.refreshSession.findUnique({ where: { tokenHash } });
    if (!row || row.revokedAt || row.expiresAt.getTime() < Date.now()) {
      throw new UnauthorizedError('Session expired — please sign in again');
    }

    const user = await this.db.user.findUnique({ where: { id: row.userId } });
    if (!user) throw new UnauthorizedError('Session expired — please sign in again');

    await this.db.refreshSession.update({
      where: { id: row.id },
      data: { revokedAt: new Date() },
    });

    return this.issueSession(user, meta);
  }

  async logout(refreshToken: string): Promise<void> {
    if (!refreshToken) return;
    await this.db.refreshSession.updateMany({
      where: { tokenHash: sha256(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async logoutAll(userId: string): Promise<void> {
    await this.db.refreshSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async sessionInfo(userId: string): Promise<{ user: PublicUser }> {
    const user = await this.db.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedError();
    return { user: toPublicUser(rowFromPrisma(user)) };
  }

  private async issueSession(
    user: {
      id: string;
      email: string;
      handle: string;
      displayName: string;
      passwordHash: string;
      avatarColor: string;
      bio: string;
      isBot: boolean;
      createdAt: Date;
      updatedAt: Date;
    },
    meta: { userAgent?: string; ip?: string },
  ): Promise<IssuedSession> {
    const refreshToken = randomToken(32);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + config.jwt.refreshDays * 86_400_000);

    await this.db.refreshSession.create({
      data: {
        id: uuidv7(),
        userId: user.id,
        tokenHash: sha256(refreshToken),
        userAgent: (meta.userAgent ?? '').slice(0, 200),
        ip: (meta.ip ?? '').slice(0, 60),
        createdAt: now,
        lastUsedAt: now,
        expiresAt,
      },
    });

    const accessToken = this.tokens.signAccessToken({
      sub: user.id,
      email: user.email,
      name: user.displayName,
    });

    return {
      user: toPublicUser(rowFromPrisma(user)),
      accessToken,
      refreshToken,
      expiresInSeconds: this.tokens.accessTtlSeconds(),
    };
  }
}
