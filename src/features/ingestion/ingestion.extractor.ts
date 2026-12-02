import { PDFParse } from 'pdf-parse';
import { PermanentIngestionError } from './ingestion.types.js';

/** Turns an uploaded file into clean plain text. */
export async function extractText(buffer: Buffer, mimeType: string): Promise<string> {
  if (mimeType === 'application/pdf') return normalizeText(await extractPdfText(buffer));
  if (mimeType === 'text/plain') return normalizeText(buffer.toString('utf8'));
  throw new PermanentIngestionError(`Unsupported document type: ${mimeType}`);
}

async function extractPdfText(buffer: Buffer): Promise<string> {
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const result = await parser.getText();
    return result.text;
  } catch {
    // A corrupt or encrypted PDF fails the same way on every retry.
    throw new PermanentIngestionError('Could not read the PDF (it may be corrupt or password-protected)');
  } finally {
    await parser.destroy();
  }
}

/**
 * Cleans extracted text so that chunks and embeddings aren't polluted by layout artefacts:
 * - PDFs break lines in the middle of sentences ("...from the date of\ndelivery."). A line
 *   break is joined into a space when the line doesn't end a sentence and the next line
 *   starts in lower case. Headings and new paragraphs keep their line break.
 * - Words hyphenated across lines ("manufac-\nturing") are rejoined.
 * - Page markers added by the PDF parser ("-- 1 of 3 --") and repeated whitespace are removed.
 */
export function normalizeText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/^-- \d+ of \d+ --$/gm, '')
    .replace(/[\t\f\v  ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/(\p{Ll})-\n(\p{Ll})/gu, '$1$2')
    .replace(/([^.!?:\n])\n(?=\p{Ll})/gu, '$1 ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
