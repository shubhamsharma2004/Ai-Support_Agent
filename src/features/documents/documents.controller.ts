import type { Request, Response } from 'express';
import { requireTenant } from '../../shared/middleware/index.js';
import type { DocumentParams, ListDocumentsQuery } from './documents.schema.js';
import { documentsService } from './documents.service.js';

export const documentsController = {
  async upload(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { kbId } = req.params as { kbId: string };
    // parseSingleUpload guarantees req.file is set.
    const file = req.file!;
    const document = await documentsService.upload(orgId, kbId, {
      originalName: file.originalname,
      buffer: file.buffer,
    });
    // 202 Accepted: the file is stored, processing continues in the background.
    res.status(202).json(document);
  },

  async list(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { kbId } = req.params as { kbId: string };
    const { status } = req.query as ListDocumentsQuery;
    res.json({ items: await documentsService.list(orgId, kbId, status) });
  },

  async get(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { kbId, documentId } = req.params as DocumentParams;
    res.json(await documentsService.get(orgId, kbId, documentId));
  },

  async listChunks(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { kbId, documentId } = req.params as DocumentParams;
    res.json({ items: await documentsService.listChunks(orgId, kbId, documentId) });
  },

  async getFile(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { kbId, documentId } = req.params as DocumentParams;
    const file = await documentsService.getFile(orgId, kbId, documentId);
    res.set({
      // Only the two types we accept at upload are ever stored, so the type is trusted.
      'Content-Type': file.mimeType === 'text/plain' ? 'text/plain; charset=utf-8' : file.mimeType,
      // RFC 6266/5987: an ASCII fallback plus the exact UTF-8 filename.
      'Content-Disposition': `inline; filename="${file.filename.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
      'Cache-Control': 'private, no-store',
    });
    res.send(file.data);
  },

  async delete(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { kbId, documentId } = req.params as DocumentParams;
    await documentsService.delete(orgId, kbId, documentId);
    res.status(204).end();
  },

  async reindex(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { kbId, documentId } = req.params as DocumentParams;
    res.status(202).json(await documentsService.reindex(orgId, kbId, documentId));
  },
};
