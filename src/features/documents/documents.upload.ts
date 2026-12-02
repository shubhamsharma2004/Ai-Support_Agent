import path from 'node:path';
import type { RequestHandler } from 'express';
import multer from 'multer';
import { env } from '../../config/env.js';
import {
  BadRequestError,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
} from '../../shared/errors/index.js';
import type { SupportedMimeType } from './documents.types.js';

export const UPLOAD_FIELD = 'file';

const upload = multer({
  // Kept in memory (bounded by fileSize) so we can hash and check the bytes before
  // anything touches the disk.
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
  // Browsers send UTF-8 filenames; without this "Résumé.pdf" would arrive garbled.
  defParamCharset: 'utf8',
}).single(UPLOAD_FIELD);

/** Runs multer and turns its errors into our error types (413 / 400). */
export const parseSingleUpload: RequestHandler = (req, res, next) => {
  upload(req, res, (err: unknown) => {
    if (!err) {
      if (!req.file) {
        next(new BadRequestError(`Attach the file as multipart/form-data field "${UPLOAD_FIELD}"`));
        return;
      }
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        next(new PayloadTooLargeError(`File is larger than ${env.MAX_UPLOAD_MB} MB`));
        return;
      }
      next(new BadRequestError(`Upload exactly one file in the "${UPLOAD_FIELD}" field`));
      return;
    }
    next(err);
  });
};

const PDF_MAGIC = Buffer.from('%PDF-');

/**
 * Decides the file type from the extension, then checks the bytes really match it.
 * The client's Content-Type header is ignored because the client can send anything.
 */
export function detectFileType(filename: string, buffer: Buffer): SupportedMimeType {
  const extension = path.extname(filename).toLowerCase();

  if (extension === '.pdf') {
    if (!buffer.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
      throw new UnsupportedMediaTypeError('File has a .pdf extension but is not a PDF');
    }
    return 'application/pdf';
  }

  if (extension === '.txt') {
    if (!isUtf8Text(buffer)) {
      throw new UnsupportedMediaTypeError('Text files must be UTF-8 encoded plain text');
    }
    return 'text/plain';
  }

  throw new UnsupportedMediaTypeError('Only .pdf and .txt files are supported');
}

function isUtf8Text(buffer: Buffer): boolean {
  if (buffer.includes(0)) return false; // NUL bytes mean binary data
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch {
    return false;
  }
}
