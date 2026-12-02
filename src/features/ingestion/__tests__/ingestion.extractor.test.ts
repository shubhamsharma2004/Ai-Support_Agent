import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { extractText, normalizeText } from '../ingestion.extractor.js';
import { PermanentIngestionError } from '../ingestion.types.js';

const SAMPLE_PDF = new URL('../../../../sample-data/acme-gadgets/warranty-policy.pdf', import.meta.url);

describe('normalizeText', () => {
  it('joins lines that were wrapped in the middle of a sentence', () => {
    expect(normalizeText('Warranty is valid from the date of\ndelivery.')).toBe(
      'Warranty is valid from the date of delivery.',
    );
  });

  it('keeps line breaks before headings and new sentences', () => {
    expect(normalizeText('Warranty period\nAll devices are covered.\nClaims take 2 days.')).toBe(
      'Warranty period\nAll devices are covered.\nClaims take 2 days.',
    );
  });

  it('rejoins words hyphenated across lines', () => {
    expect(normalizeText('defects in manufac-\nturing')).toBe('defects in manufacturing');
  });

  it('removes page markers, CRLF and repeated whitespace', () => {
    expect(normalizeText('Page one.\r\n\r\n-- 1 of 2 --\r\n\r\n\r\nPage   two.\t ')).toBe(
      'Page one.\n\nPage two.',
    );
  });
});

describe('extractText', () => {
  it('extracts clean text from a PDF', async () => {
    const text = await extractText(await readFile(SAMPLE_PDF), 'application/pdf');
    expect(text).toContain(
      'All Acme Gadgets electronics come with a 1-year limited warranty from the date of delivery.',
    );
    expect(text).not.toContain('-- 1 of 1 --');
  });

  it('decodes UTF-8 text files', async () => {
    const text = await extractText(Buffer.from('Café hours:\r\n9–5 daily.'), 'text/plain');
    expect(text).toBe('Café hours:\n9–5 daily.');
  });

  it('reports a corrupt PDF as a permanent failure', async () => {
    const corrupt = Buffer.from('%PDF-1.4\nthis is not really a pdf');
    await expect(extractText(corrupt, 'application/pdf')).rejects.toBeInstanceOf(
      PermanentIngestionError,
    );
  });
});
