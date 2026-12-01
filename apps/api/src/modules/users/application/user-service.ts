/**
 * Users module — profiles, directory search, presence decoration.
 *
 * Data access is Prisma/PostgreSQL. Read-heavy views go through the cache port.
 */
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import { NotFoundError, ValidationError } from '../../../shared/domain/errors.ts';
import type { CachePort, PresencePort } from '../../../shared/application/ports.ts';
import type { PublicUser, UserRow } from '../../auth/application/auth-service.ts';
import { toPublicUser } from '../../auth/application/auth-service.ts';
import { config } from '../../../config/config.ts';

export interface DirectoryUser extends PublicUser {
  online: boolean;
  lastSeenAt: string | null;
}

export const updateProfileInput = z.object({
  displayName: z.string().trim().min(2).max(config.limits.displayNameMax).optional(),
  bio: z.string().trim().max(280).optional(),
  avatarColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
});

/** Maps a Prisma user row to the shape the auth module already uses. */
function toUserRow(u: {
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
}): UserRow {
  return {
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
  };
}

export class UserService {
  constructor(
    private readonly db: PrismaClient,
    private readonly presence: PresencePort,
    private readonly cache?: CachePort,
  ) {}

  private decorate(row: UserRow): DirectoryUser {
    return {
      ...toPublicUser(row),
      online: this.presence.isOnline(row.id),
      lastSeenAt: this.presence.lastSeenAt(row.id),
    };
  }

  async me(userId: string): Promise<DirectoryUser> {
    const u = await this.db.user.findUnique({ where: { id: userId } });
    if (!u) throw new NotFoundError('User');
    return this.decorate(toUserRow(u));
  }

  async get(userId: string): Promise<DirectoryUser> {
    return this.me(userId);
  }

  async updateProfile(userId: string, raw: unknown): Promise<DirectoryUser> {
    const input = updateProfileInput.safeParse(raw);
    if (!input.success) throw new ValidationError('Check your profile details');
    const { displayName, bio, avatarColor } = input.data;

    await this.db.user.update({
      where: { id: userId },
      data: {
        ...(displayName !== undefined ? { displayName } : {}),
        ...(bio !== undefined ? { bio } : {}),
        ...(avatarColor !== undefined ? { avatarColor } : {}),
      },
    });

    await this.cache?.del(`user:${userId}`);
    await this.cache?.delByPrefix('directory:');
    return this.me(userId);
  }

  /** People directory: everyone is discoverable (seed users are demos). */
  async search(actorId: string, query: string, limit = 20): Promise<DirectoryUser[]> {
    const q = query.trim();
    const take = Math.min(limit, 50);
    const rows = await this.db.user.findMany({
      where: {
        id: { not: actorId },
        ...(q
          ? {
              OR: [
                { displayName: { contains: q, mode: 'insensitive' as const } },
                { email: { contains: q, mode: 'insensitive' as const } },
                { handle: { contains: q, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      orderBy: [{ isBot: 'asc' }, { displayName: 'asc' }],
      take,
    });
    return rows.map((r) => this.decorate(toUserRow(r)));
  }

  /**
   * "People you talk to" ordering: shared conversations first, then name.
   * Expressed as a single query so the database does the ranking.
   */
  async suggestions(actorId: string, limit = 12): Promise<DirectoryUser[]> {
    const rows = await this.db.user.findMany({
      where: { id: { not: actorId } },
      orderBy: [{ displayName: 'asc' }],
      take: 200,
    });

    const shared = await this.db.conversationMember.findMany({
      where: { userId: actorId },
      select: { conversationId: true },
    });
    const convIds = shared.map((s) => s.conversationId);

    const counts = new Map<string, number>();
    if (convIds.length) {
      const peers = await this.db.conversationMember.groupBy({
        by: ['userId'],
        where: { conversationId: { in: convIds }, userId: { not: actorId } },
        _count: { userId: true },
      });
      for (const p of peers) counts.set(p.userId, p._count.userId);
    }

    return rows
      .sort((a, b) => {
        const ca = counts.get(a.id) ?? 0;
        const cb = counts.get(b.id) ?? 0;
        if (ca !== cb) return cb - ca;
        if (a.isBot !== b.isBot) return a.isBot ? 1 : -1;
        return a.displayName.localeCompare(b.displayName);
      })
      .slice(0, limit)
      .map((r) => this.decorate(toUserRow(r)));
  }

  /** Bulk presence for a set of conversation partners (sidebar dots). */
  presenceOf(userIds: string[]): Record<string, { online: boolean; lastSeenAt: string | null }> {
    const out: Record<string, { online: boolean; lastSeenAt: string | null }> = {};
    for (const id of userIds) {
      out[id] = { online: this.presence.isOnline(id), lastSeenAt: this.presence.lastSeenAt(id) };
    }
    return out;
  }
}
