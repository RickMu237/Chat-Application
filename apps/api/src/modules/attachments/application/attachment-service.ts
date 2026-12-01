/**
 * Attachments module — upload authorization, validation, metadata, access.
 *
 * Storage is behind ObjectStoragePort: local disk in development, Supabase
 * Storage when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are configured.
 * Metadata lives in PostgreSQL via Prisma.
 */
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { uuidv7 } from '../../../shared/domain/ids.ts';
import { BadRequestError, NotFoundError, ValidationError } from '../../../shared/domain/errors.ts';
import type { ObjectStoragePort } from '../../../shared/application/ports.ts';
import { config } from '../../../config/config.ts';
import { checksumOf } from '../../../shared/infrastructure/storage.ts';
import type { Logger } from '../../../shared/infrastructure/logger.ts';

export interface AttachmentDTO {
  id: string;
  name: string;
  mime: string;
  size: number;
  url: string;
  createdAt: string;
}

export const ALLOWED_MIME = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml',
  'application/pdf', 'text/plain', 'text/csv', 'text/markdown',
  'application/zip',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/webm',
  'video/mp4', 'video/webm',
]);

export class AttachmentService {
  constructor(
    private readonly db: PrismaClient,
    private readonly storage: ObjectStoragePort,
    private readonly log: Logger,
  ) {}

  async save(
    uploaderId: string,
    file: { originalName: string; mime: string; data: Buffer },
  ): Promise<AttachmentDTO> {
    const { originalName, mime, data } = file;

    if (!data.length) throw new BadRequestError('The file is empty');
    if (data.length > config.limits.attachmentMaxBytes) {
      throw new BadRequestError(
        `Files must be under ${Math.round(config.limits.attachmentMaxBytes / 1024 / 1024)} MB`,
      );
    }
    if (!ALLOWED_MIME.has(mime)) {
      throw new ValidationError(`Files of type “${mime || 'unknown'}” are not allowed`);
    }

    const id = uuidv7();
    const safeExt = path.extname(originalName).slice(0, 12).replace(/[^.\w]/g, '');
    const storageKey = `${id}${safeExt}`;

    await this.storage.put(storageKey, data, mime);

    const row = await this.db.attachment.create({
      data: {
        id,
        uploaderId,
        originalName: originalName.slice(0, 255),
        mimeType: mime,
        sizeBytes: data.length,
        storageKey,
        checksum: checksumOf(data),
        status: 'uploaded',
      },
    });

    this.log.info('attachment.saved', { attachmentId: id, bytes: data.length });
    return {
      id,
      name: originalName,
      mime,
      size: data.length,
      url: `/api/attachments/${id}/content`,
      createdAt: row.createdAt.toISOString(),
    };
  }

  /** Access control: uploader, or a member of the conversation the file was sent to. */
  async content(
    actorId: string,
    attachmentId: string,
  ): Promise<{ name: string; mime: string; data: Buffer }> {
    const row = await this.db.attachment.findUnique({ where: { id: attachmentId } });
    if (!row) throw new NotFoundError('Attachment');

    let allowed = row.uploaderId === actorId;

    if (!allowed && row.messageId) {
      const msg = await this.db.message.findUnique({
        where: { id: row.messageId },
        select: { conversationId: true },
      });
      if (msg) {
        const membership = await this.db.conversationMember.findUnique({
          where: {
            conversationId_userId: {
              conversationId: msg.conversationId,
              userId: actorId,
            },
          },
          select: { userId: true },
        });
        allowed = Boolean(membership);
      }
    }

    if (!allowed) throw new NotFoundError('Attachment');

    const data = await this.storage.get(row.storageKey);
    return { name: row.originalName, mime: row.mimeType, data };
  }

  async meta(attachmentId: string): Promise<AttachmentDTO | null> {
    const row = await this.db.attachment.findUnique({ where: { id: attachmentId } });
    if (!row) return null;
    return {
      id: row.id,
      name: row.originalName,
      mime: row.mimeType,
      size: row.sizeBytes,
      url: `/api/attachments/${row.id}/content`,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
