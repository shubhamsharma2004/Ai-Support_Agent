import type { ChunkingOptions, TextChunk } from './ingestion.types.js';

export const DEFAULT_CHUNKING: ChunkingOptions = { maxTokens: 800, overlapTokens: 100 };

/**
 * Rough token count: about 4 characters per token for English text. Each model has its
 * own tokenizer, and chunk sizes only need to be approximately right, so a heuristic is
 * enough and avoids shipping a tokenizer for a model we don't use.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

interface Sentence {
  text: string;
  tokens: number;
  /** True for the first sentence of a paragraph, so the paragraph break can be kept. */
  startsParagraph: boolean;
}

const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' });

function splitIntoSentences(text: string, maxTokens: number): Sentence[] {
  const sentences: Sentence[] = [];
  for (const paragraph of text.split(/\n+/)) {
    let first = true;
    for (const { segment } of sentenceSegmenter.segment(paragraph)) {
      const sentence = segment.trim();
      if (!sentence) continue;
      for (const piece of splitOversized(sentence, maxTokens)) {
        // +1 character for the space/newline that joins it to the previous sentence, so the
        // sum of sentence tokens is never less than the tokens of the joined chunk.
        sentences.push({ text: piece, tokens: estimateTokens(`${piece} `), startsParagraph: first });
        first = false;
      }
    }
  }
  return sentences;
}

/** A "sentence" longer than a whole chunk (e.g. a huge table row) is cut at word boundaries. */
function splitOversized(sentence: string, maxTokens: number): string[] {
  if (estimateTokens(sentence) <= maxTokens) return [sentence];
  const pieces: string[] = [];
  let current = '';
  for (const word of sentence.split(/\s+/)) {
    const candidate = current ? `${current} ${word}` : word;
    if (current && estimateTokens(`${candidate} `) > maxTokens) {
      pieces.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

function joinSentences(sentences: Sentence[]): string {
  return sentences
    .map((s, i) => (i === 0 ? s.text : `${s.startsParagraph ? '\n' : ' '}${s.text}`))
    .join('');
}

const totalTokens = (sentences: Sentence[]) => sentences.reduce((sum, s) => sum + s.tokens, 0);

/**
 * Splits text into chunks of at most ~maxTokens, cutting only between sentences.
 *
 * Why sentence-aware: a chunk that ends mid-sentence embeds a half-thought, which
 * matches queries poorly and gives the LLM broken context.
 * Why overlap: the last ~overlapTokens of each chunk are repeated at the start of the
 * next, so a fact that sits on a chunk boundary is still complete in one chunk.
 */
export function chunkText(text: string, options: ChunkingOptions = DEFAULT_CHUNKING): TextChunk[] {
  const { maxTokens, overlapTokens } = options;
  if (overlapTokens >= maxTokens) throw new Error('overlapTokens must be smaller than maxTokens');

  const sentences = splitIntoSentences(text, maxTokens);
  const chunks: TextChunk[] = [];
  let current: Sentence[] = [];
  // Sentences carried over from the previous chunk; a chunk of only overlap is never emitted.
  let overlapCount = 0;

  const emit = () => {
    const content = joinSentences(current);
    chunks.push({ chunkIndex: chunks.length, content, tokenCount: estimateTokens(content) });
  };

  for (const sentence of sentences) {
    if (current.length > overlapCount && totalTokens(current) + sentence.tokens > maxTokens) {
      emit();
      current = takeOverlap(current, overlapTokens);
      // Drop the overlap if it would not leave room for the next sentence.
      while (current.length > 0 && totalTokens(current) + sentence.tokens > maxTokens) {
        current.shift();
      }
      overlapCount = current.length;
    }
    current.push(sentence);
  }
  if (current.length > overlapCount) emit();

  return chunks;
}

/** The trailing sentences of a chunk that fit in the overlap budget. */
function takeOverlap(sentences: Sentence[], overlapTokens: number): Sentence[] {
  const overlap: Sentence[] = [];
  let tokens = 0;
  for (let i = sentences.length - 1; i >= 0; i--) {
    const sentence = sentences[i]!;
    if (tokens + sentence.tokens > overlapTokens) break;
    overlap.unshift(sentence);
    tokens += sentence.tokens;
  }
  return overlap;
}
