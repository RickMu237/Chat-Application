import { Router, type Request } from 'express';
import multer from 'multer';
import type { AttachmentService } from '../application/attachment-service.ts';
import type { TokenPort } from '../../../shared/application/ports.ts';
import { asyncHandler, requireAuth, type AuthedRequest } from '../../../shared/presentation/http.ts';
import { config } from '../../../config/config.ts';

/**
 * Multer holds uploads in memory (max 15 MB) and hands bytes to the service,
 * which validates type/size before persisting (blueprint §12).
 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.limits.attachmentMaxBytes, files: 1 },
});

export function createAttachmentRouter(deps: { attachments: AttachmentService; tokens: TokenPort }): Router {
  const router = Router();
  const auth = requireAuth(deps.tokens);

  router.post(
    '/',
    auth,
    upload.single('file'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const file = (req as Request & { file?: { originalname: string; mimetype: string; buffer: Buffer } }).file;
      if (!file) {
        res.status(400).json({ error: { code: 'NO_FILE', message: 'Attach a file to upload' } });
        return;
      }
      const dto = await await deps.attachments.save(req.userId!, {
        originalName: file.originalname || 'file',
        mime: file.mimetype,
        data: file.buffer,
      });
      res.status(201).json({ attachment: dto });
    }),
  );

  // Content is served through this authorized route; <img>/<video>/<a> tags use
  // ?token=… because they cannot set Authorization headers.
  router.get(
    '/:id/content',
    auth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const { name, mime, data } = await await deps.attachments.content(req.userId!, req.params.id!);
      res.setHeader('content-type', mime);
      res.setHeader('content-length', String(data.length));
      res.setHeader('cache-control', 'private, max-age=86400');
      // Inline for safe media, download for the rest.
      const inline = /^(image|audio|video|text)\//.test(mime) || mime === 'application/pdf';
      res.setHeader(
        'content-disposition',
        `${inline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(name)}"`,
      );
      res.send(data);
    }),
  );

  router.get('/:id', auth, async (req: AuthedRequest, res, next) => {
    try {
      const meta = await deps.attachments.meta(req.params.id!);
      if (!meta) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Attachment not found' } });
        return;
      }
      res.json({ attachment: meta });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
