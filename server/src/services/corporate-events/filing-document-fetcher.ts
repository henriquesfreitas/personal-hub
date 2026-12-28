import { promisify } from 'node:util';
import {
  inflate as inflateCallback,
  inflateRaw as inflateRawCallback,
} from 'node:zlib';
import { parse } from 'node-html-parser';
import {
  fetchWithSsrfRedirects,
  readBoundedBuffer,
  type DnsLookupFn,
} from '../../lib/http-safe.js';
import type { DeduplicatedCandidate } from './event-prefilter.js';

const inflateAsync = promisify(inflateCallback);
const inflateRawAsync = promisify(inflateRawCallback);

/**
 * Strict official domain allowlist for corporate filing document downloads.
 * Subdomains (e.g. www.rad.cvm.gov.br) are allowed via `matchesDomain`.
 */
export const ALLOWED_FILING_DOCUMENT_DOMAINS: ReadonlySet<string> = new Set([
  'rad.cvm.gov.br',
  'dados.cvm.gov.br',
  'fnet.bmfbovespa.com.br',
  'sistemaswebb3-listados.b3.com.br',
]);

export const DEFAULT_MAX_DOCUMENT_FETCHES = 15;
export const DEFAULT_DOCUMENT_FETCH_CONCURRENCY = 2;
export const DEFAULT_DOCUMENT_FETCH_TIMEOUT_MS = 12_000;
export const DEFAULT_MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_DECOMPRESSED_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_EXCERPT_CHARS = 5_000;

const MAX_PDF_STREAMS_TO_INSPECT = 60;
const MIN_USEFUL_EXCERPT_CHARS = 60;
const DOCUMENT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface FetchFilingDocumentOptions {
  fetchImpl?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  timeoutMs?: number;
  maxBytes?: number;
  maxDecompressedBytes?: number;
  maxExcerptChars?: number;
}

export interface EnrichCandidatesDocumentOptions extends FetchFilingDocumentOptions {
  maxDocuments?: number;
  concurrency?: number;
}

const WIN1252_MAP: Readonly<Record<number, string>> = {
  0x80: '€',
  0x82: '‚',
  0x83: 'ƒ',
  0x84: '„',
  0x85: '…',
  0x86: '†',
  0x87: '‡',
  0x88: 'ˆ',
  0x89: '‰',
  0x8a: 'Š',
  0x8b: '‹',
  0x8c: 'Œ',
  0x8e: 'Ž',
  0x91: '‘',
  0x92: '’',
  0x93: '“',
  0x94: '”',
  0x95: '•',
  0x96: '–',
  0x97: '—',
  0x98: '˜',
  0x99: '™',
  0x9a: 'š',
  0x9b: '›',
  0x9c: 'œ',
  0x9e: 'ž',
  0x9f: 'Ÿ',
};

function decodeWin1252Byte(byte: number): string {
  if (byte >= 0x80 && byte <= 0x9f) {
    return WIN1252_MAP[byte] ?? '';
  }
  return String.fromCharCode(byte);
}

function decodeTextBuffer(buffer: Buffer, contentType: string | null): string {
  const lowerCt = (contentType ?? '').toLowerCase();
  if (lowerCt.includes('iso-8859-1') || lowerCt.includes('windows-1252') || lowerCt.includes('latin1')) {
    return new TextDecoder('windows-1252').decode(buffer);
  }

  // Peek at HTML/XML encoding declarations before assuming UTF-8.
  const headAscii = buffer.subarray(0, Math.min(buffer.length, 1024)).toString('latin1').toLowerCase();
  if (
    headAscii.includes('charset=iso-8859-1') ||
    headAscii.includes('charset="iso-8859-1"') ||
    headAscii.includes('encoding="iso-8859-1"') ||
    headAscii.includes('charset=windows-1252') ||
    headAscii.includes('charset="windows-1252"')
  ) {
    return new TextDecoder('windows-1252').decode(buffer);
  }

  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  const replacementCount = (utf8.match(/\uFFFD/g) ?? []).length;
  if (replacementCount > 4) {
    return new TextDecoder('windows-1252').decode(buffer);
  }
  return utf8;
}

/** Normalizes extracted filing text into clean paragraphs bounded to `maxChars`. */
export function normalizeFilingExcerpt(
  rawText: string,
  maxChars: number = DEFAULT_MAX_EXCERPT_CHARS,
): string | null {
  const cleaned = rawText
    .replaceAll('\0', ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (cleaned.length < MIN_USEFUL_EXCERPT_CHARS) {
    return null;
  }

  const sample = cleaned.slice(0, Math.min(cleaned.length, 2000));
  const letters = (sample.match(/[A-Za-zÀ-ÖØ-öø-ÿ]/g) ?? []).length;
  const printable = (
    sample.match(/[A-Za-zÀ-ÖØ-öø-ÿ0-9\s.,;:!?()[\]{}/\\\-–—%$€£@#&*+="'°ºª]/g) ?? []
  ).length;

  // Reject binary/garbled/scanned-image output where characters are mostly non-text noise.
  if (letters / sample.length < 0.25 || printable / sample.length < 0.72) {
    return null;
  }

  if (cleaned.length <= maxChars) {
    return cleaned;
  }

  const sliced = cleaned.slice(0, maxChars);
  const lastBreak = Math.max(sliced.lastIndexOf('\n'), sliced.lastIndexOf('. '));
  return (lastBreak > maxChars * 0.7 ? sliced.slice(0, lastBreak + 1) : sliced).trim();
}

/** Extracts readable text from HTML or XML filings (CVM RAD / B3 FNET). */
export function extractTextFromHtmlOrXml(
  rawMarkup: string,
  maxChars: number = DEFAULT_MAX_EXCERPT_CHARS,
): string | null {
  const root = parse(rawMarkup);
  for (const el of root.querySelectorAll('script, style, noscript, svg, template, head')) {
    el.remove();
  }

  // Insert line breaks around block elements so tables/headings don't mash words together.
  const htmlWithBreaks = root
    .toString()
    .replace(/<\/(?:p|div|tr|li|h[1-6]|section|article|blockquote|br\s*\/?)>/gi, '$&\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, ' | ');

  const text = parse(htmlWithBreaks).text;
  return normalizeFilingExcerpt(text, maxChars);
}

function hexToUtf16String(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (clean.length === 0) return '';
  const padded = clean.length % 2 === 0 ? clean : `${clean}0`;
  if (padded.length >= 4 && padded.length % 4 === 0) {
    let out = '';
    for (let i = 0; i < padded.length; i += 4) {
      const codeUnit = Number.parseInt(padded.slice(i, i + 4), 16);
      if (Number.isFinite(codeUnit) && codeUnit > 0) {
        out += String.fromCharCode(codeUnit);
      }
    }
    return out;
  }
  let out = '';
  for (let i = 0; i < padded.length; i += 2) {
    const byte = Number.parseInt(padded.slice(i, i + 2), 16);
    if (Number.isFinite(byte)) {
      out += decodeWin1252Byte(byte);
    }
  }
  return out;
}

/** Parses PDF `ToUnicode` CMap `beginbfchar` / `beginbfrange` mappings into a glyph lookup table. */
function parseToUnicodeCMap(content: string, cmap: Map<string, string>): void {
  const bfcharRegex = /beginbfchar([\s\S]*?)endbfchar/g;
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = bfcharRegex.exec(content)) !== null) {
    const body = blockMatch[1] ?? '';
    const pairRegex = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let pairMatch: RegExpExecArray | null;
    while ((pairMatch = pairRegex.exec(body)) !== null) {
      const src = pairMatch[1]?.toUpperCase();
      const dst = pairMatch[2];
      if (!src || !dst) continue;
      const decoded = hexToUtf16String(dst);
      if (decoded) {
        cmap.set(src, decoded);
      }
    }
  }

  const bfrangeRegex = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((blockMatch = bfrangeRegex.exec(content)) !== null) {
    const body = blockMatch[1] ?? '';
    const lines = body.split(/\r?\n/);
    for (const line of lines) {
      const rangeMatch =
        /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]+)\])/.exec(line);
      if (!rangeMatch?.[1] || !rangeMatch[2]) continue;

      const srcHexLen = rangeMatch[1].length;
      const start = Number.parseInt(rangeMatch[1], 16);
      const end = Number.parseInt(rangeMatch[2], 16);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 512) {
        continue;
      }

      if (rangeMatch[3]) {
        const dstStart = Number.parseInt(rangeMatch[3], 16);
        if (!Number.isFinite(dstStart)) continue;
        for (let code = start; code <= end; code += 1) {
          const srcKey = code.toString(16).toUpperCase().padStart(srcHexLen, '0');
          const unicodeVal = dstStart + (code - start);
          if (unicodeVal > 0 && unicodeVal <= 0xffff) {
            cmap.set(srcKey, String.fromCharCode(unicodeVal));
          }
        }
      } else if (rangeMatch[4]) {
        const targets = Array.from(rangeMatch[4].matchAll(/<([0-9A-Fa-f]+)>/g)).map((m) => m[1]);
        for (let offset = 0; offset <= end - start && offset < targets.length; offset += 1) {
          const dstHex = targets[offset];
          if (!dstHex) continue;
          const srcKey = (start + offset).toString(16).toUpperCase().padStart(srcHexLen, '0');
          const decoded = hexToUtf16String(dstHex);
          if (decoded) {
            cmap.set(srcKey, decoded);
          }
        }
      }
    }
  }
}

function decodePdfLiteralString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i] ?? '';
    if (ch !== '\\') {
      out += decodeWin1252Byte(ch.charCodeAt(0) & 0xff);
      continue;
    }

    const next = raw[i + 1];
    if (next === undefined) break;
    i += 1;

    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\n';
    else if (next === 't') out += ' ';
    else if (next === 'b' || next === 'f') out += ' ';
    else if (next === '(' || next === ')' || next === '\\') out += next;
    else if (next === '\r') {
      if (raw[i + 1] === '\n') i += 1;
    } else if (next === '\n') {
      // Escaped line continuation
    } else if (next >= '0' && next <= '7') {
      let octal = next;
      for (let k = 0; k < 2; k += 1) {
        const digit = raw[i + 1];
        if (digit !== undefined && digit >= '0' && digit <= '7') {
          octal += digit;
          i += 1;
        } else {
          break;
        }
      }
      const code = Number.parseInt(octal, 8) & 0xff;
      out += decodeWin1252Byte(code);
    } else {
      out += decodeWin1252Byte(next.charCodeAt(0) & 0xff);
    }
  }
  return out;
}

function decodePdfHexString(hexRaw: string, cmap: ReadonlyMap<string, string>): string {
  const hex = hexRaw.replace(/\s+/g, '').toUpperCase();
  if (!hex) return '';

  // UTF-16BE BOM
  if (hex.startsWith('FEFF') && hex.length > 4) {
    return hexToUtf16String(hex.slice(4));
  }

  // Try 2-byte (4 hex chars) CID/ToUnicode mapping first, then 1-byte (2 hex chars).
  if (cmap.size > 0) {
    if (hex.length % 4 === 0) {
      let mappedCount = 0;
      let out = '';
      for (let i = 0; i < hex.length; i += 4) {
        const key = hex.slice(i, i + 4);
        const mapped = cmap.get(key);
        if (mapped !== undefined) {
          out += mapped;
          mappedCount += 1;
        } else {
          const code = Number.parseInt(key, 16);
          out += code >= 0x20 && code <= 0xff ? decodeWin1252Byte(code) : '';
        }
      }
      if (mappedCount > 0) return out;
    }

    if (hex.length % 2 === 0) {
      let mappedCount = 0;
      let out = '';
      for (let i = 0; i < hex.length; i += 2) {
        const key = hex.slice(i, i + 2);
        const mapped = cmap.get(key);
        if (mapped !== undefined) {
          out += mapped;
          mappedCount += 1;
        } else {
          const code = Number.parseInt(key, 16);
          out += decodeWin1252Byte(code);
        }
      }
      if (mappedCount > 0) return out;
    }
  }

  // Fallback to single-byte Win1252 decoding
  const padded = hex.length % 2 === 0 ? hex : `${hex}0`;
  let out = '';
  for (let i = 0; i < padded.length; i += 2) {
    const byte = Number.parseInt(padded.slice(i, i + 2), 16);
    if (Number.isFinite(byte) && byte >= 0x09) {
      out += decodeWin1252Byte(byte);
    }
  }
  return out;
}

/** Extracts text tokens from a single decoded PDF content stream. */
function extractTextFromPdfContentStream(
  streamText: string,
  cmap: ReadonlyMap<string, string>,
): string {
  const blocks: string[] = [];
  const btRegex = /\bBT\b([\s\S]*?)\bET\b/g;
  let match: RegExpExecArray | null;

  while ((match = btRegex.exec(streamText)) !== null) {
    const body = match[1] ?? '';
    let blockOut = '';
    let i = 0;

    while (i < body.length) {
      const ch = body[i] ?? '';

      // Literal string (...)
      if (ch === '(') {
        let depth = 1;
        let escaped = false;
        let j = i + 1;
        while (j < body.length && depth > 0) {
          const c = body[j] ?? '';
          if (escaped) {
            escaped = false;
          } else if (c === '\\') {
            escaped = true;
          } else if (c === '(') {
            depth += 1;
          } else if (c === ')') {
            depth -= 1;
          }
          j += 1;
        }
        const literalContent = body.slice(i + 1, Math.max(i + 1, j - 1));
        const lookahead = body.slice(j, j + 16).trimStart();
        if (/^(?:Tj|'|")/.test(lookahead)) {
          blockOut += decodePdfLiteralString(literalContent);
          if (lookahead.startsWith("'") || lookahead.startsWith('"')) {
            blockOut += '\n';
          }
        }
        i = j;
        continue;
      }

      // Hex string <...> (not dictionary <<...>>)
      if (ch === '<' && body[i + 1] !== '<') {
        const endIdx = body.indexOf('>', i + 1);
        if (endIdx < 0) break;
        const hexContent = body.slice(i + 1, endIdx);
        const lookahead = body.slice(endIdx + 1, endIdx + 17).trimStart();
        if (/^(?:Tj|'|")/.test(lookahead)) {
          blockOut += decodePdfHexString(hexContent, cmap);
          if (lookahead.startsWith("'") || lookahead.startsWith('"')) {
            blockOut += '\n';
          }
        }
        i = endIdx + 1;
        continue;
      }

      // Array [...] followed by TJ
      if (ch === '[') {
        let j = i + 1;
        let inParen = false;
        let parenDepth = 0;
        let escaped = false;
        while (j < body.length) {
          const c = body[j] ?? '';
          if (inParen) {
            if (escaped) escaped = false;
            else if (c === '\\') escaped = true;
            else if (c === '(') parenDepth += 1;
            else if (c === ')') {
              parenDepth -= 1;
              if (parenDepth <= 0) inParen = false;
            }
          } else if (c === '(') {
            inParen = true;
            parenDepth = 1;
          } else if (c === ']') {
            j += 1;
            break;
          }
          j += 1;
        }
        const arrayBody = body.slice(i + 1, Math.max(i + 1, j - 1));
        const lookahead = body.slice(j, j + 16).trimStart();
        if (lookahead.startsWith('TJ')) {
          let k = 0;
          while (k < arrayBody.length) {
            const ac = arrayBody[k] ?? '';
            if (ac === '(') {
              let depth = 1;
              let esc = false;
              let end = k + 1;
              while (end < arrayBody.length && depth > 0) {
                const c = arrayBody[end] ?? '';
                if (esc) esc = false;
                else if (c === '\\') esc = true;
                else if (c === '(') depth += 1;
                else if (c === ')') depth -= 1;
                end += 1;
              }
              blockOut += decodePdfLiteralString(arrayBody.slice(k + 1, Math.max(k + 1, end - 1)));
              k = end;
            } else if (ac === '<' && arrayBody[k + 1] !== '<') {
              const end = arrayBody.indexOf('>', k + 1);
              if (end < 0) break;
              blockOut += decodePdfHexString(arrayBody.slice(k + 1, end), cmap);
              k = end + 1;
            } else if (ac === '-' || (ac >= '0' && ac <= '9')) {
              const numMatch = /^-?\d+(?:\.\d+)?/.exec(arrayBody.slice(k));
              if (numMatch?.[0]) {
                const kerning = Number.parseFloat(numMatch[0]);
                if (Number.isFinite(kerning) && kerning <= -120 && !blockOut.endsWith(' ')) {
                  blockOut += ' ';
                }
                k += numMatch[0].length;
              } else {
                k += 1;
              }
            } else {
              k += 1;
            }
          }
        }
        i = j;
        continue;
      }

      // Line/position operators T*, Td, TD, Tm -> insert space or newline boundary
      if (ch === 'T') {
        const op = body.slice(i, i + 2);
        const prev = i > 0 ? body[i - 1] : ' ';
        const next = body[i + 2] ?? ' ';
        const isBoundary =
          (prev === ' ' || prev === '\n' || prev === '\r' || prev === '\t') &&
          (next === ' ' || next === '\n' || next === '\r' || next === '\t' || next === '(' || next === '[' || next === '<');
        if (isBoundary && (op === 'T*' || op === 'Td' || op === 'TD' || op === 'Tm')) {
          if (blockOut.length > 0 && !blockOut.endsWith('\n') && !blockOut.endsWith(' ')) {
            blockOut += op === 'T*' ? '\n' : ' ';
          }
          i += 2;
          continue;
        }
      }

      i += 1;
    }

    const trimmed = blockOut.trim();
    if (trimmed) {
      blocks.push(trimmed);
    }
  }

  return blocks.join('\n');
}

/**
 * Pure-Node PDF text extractor supporting uncompressed and FlateDecode streams,
 * PDF literal/hex strings, Win1252 encoding, and `ToUnicode` CMap tables.
 * Bounds total decompressed memory and rejects unreadable/scanned-image PDFs cleanly.
 */
export async function extractTextFromPdfBuffer(
  buffer: Buffer,
  options: { maxDecompressedBytes?: number; maxExcerptChars?: number } = {},
): Promise<string | null> {
  const maxDecompressedBytes = options.maxDecompressedBytes ?? DEFAULT_MAX_DECOMPRESSED_BYTES;
  const maxExcerptChars = options.maxExcerptChars ?? DEFAULT_MAX_EXCERPT_CHARS;

  const rawLatin1 = buffer.toString('latin1');
  if (!rawLatin1.includes('%PDF-')) {
    return null;
  }

  const decodedStreams: string[] = [];
  let totalDecompressedBytes = 0;
  let inspectedStreams = 0;
  let searchPos = 0;

  while (inspectedStreams < MAX_PDF_STREAMS_TO_INSPECT && totalDecompressedBytes < maxDecompressedBytes) {
    const streamIdx = rawLatin1.indexOf('stream', searchPos);
    if (streamIdx < 0) break;

    const endStreamIdx = rawLatin1.indexOf('endstream', streamIdx + 6);
    if (endStreamIdx < 0) break;
    searchPos = endStreamIdx + 9;

    // Inspect preceding dictionary header to detect FlateDecode and skip image streams.
    const dictStart = Math.max(0, streamIdx - 512);
    const dictSlice = rawLatin1.slice(dictStart, streamIdx);
    if (/\/Subtype\s*\/Image\b/.test(dictSlice) || /\/DCTDecode\b|\/JPXDecode\b|\/JBIG2Decode\b/.test(dictSlice)) {
      continue;
    }

    let dataStart = streamIdx + 6;
    if (rawLatin1[dataStart] === '\r' && rawLatin1[dataStart + 1] === '\n') {
      dataStart += 2;
    } else if (rawLatin1[dataStart] === '\n' || rawLatin1[dataStart] === '\r') {
      dataStart += 1;
    } else {
      continue;
    }

    let dataEnd = endStreamIdx;
    while (dataEnd > dataStart && (rawLatin1[dataEnd - 1] === '\n' || rawLatin1[dataEnd - 1] === '\r')) {
      dataEnd -= 1;
    }
    if (dataEnd <= dataStart) continue;

    inspectedStreams += 1;
    const rawSlice = buffer.subarray(dataStart, dataEnd);
    const isFlate = /\/FlateDecode\b/.test(dictSlice);
    const remainingBudget = maxDecompressedBytes - totalDecompressedBytes;
    if (remainingBudget <= 0) break;

    let streamBuf: Buffer;
    if (isFlate) {
      try {
        streamBuf = await inflateAsync(rawSlice, { maxOutputLength: remainingBudget });
      } catch {
        try {
          streamBuf = await inflateRawAsync(rawSlice, { maxOutputLength: remainingBudget });
        } catch {
          continue;
        }
      }
    } else {
      if (rawSlice.byteLength > remainingBudget) continue;
      streamBuf = rawSlice;
    }

    totalDecompressedBytes += streamBuf.byteLength;
    decodedStreams.push(streamBuf.toString('latin1'));
  }

  // Pass 1: build combined ToUnicode CMap from any CMap streams.
  const cmap = new Map<string, string>();
  for (const streamText of decodedStreams) {
    if (streamText.includes('beginbfchar') || streamText.includes('beginbfrange')) {
      parseToUnicodeCMap(streamText, cmap);
    }
  }

  // Pass 2: extract text from all content streams containing BT...ET blocks.
  const textParts: string[] = [];
  let accumulatedChars = 0;
  for (const streamText of decodedStreams) {
    if (!streamText.includes('BT') || !streamText.includes('ET')) continue;
    const extracted = extractTextFromPdfContentStream(streamText, cmap);
    if (!extracted) continue;
    textParts.push(extracted);
    accumulatedChars += extracted.length;
    if (accumulatedChars >= maxExcerptChars * 2) {
      break;
    }
  }

  return normalizeFilingExcerpt(textParts.join('\n\n'), maxExcerptChars);
}

/** Extracts the first readable filing document (.pdf, .htm, .html, .xml, .txt) from a ZIP buffer. */
async function extractBestDocumentFromZipBuffer(
  buffer: Buffer,
  maxDecompressedBytes: number,
): Promise<{ fileName: string; data: Buffer } | null> {
  const minOffset = Math.max(0, buffer.length - 65_557);
  let eocdOffset = -1;
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) return null;

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);

  interface ZipCandidate {
    fileName: string;
    priority: number;
    compressionMethod: number;
    compressedSize: number;
    uncompressedSize: number;
    localHeaderOffset: number;
  }

  const candidates: ZipCandidate[] = [];
  let cursor = centralDirOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      break;
    }

    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const fileNameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);
    const fileName = buffer.toString('utf-8', cursor + 46, cursor + 46 + fileNameLength);

    cursor += 46 + fileNameLength + extraLength + commentLength;

    const lower = fileName.toLowerCase();
    let priority = 0;
    if (lower.endsWith('.pdf')) priority = 3;
    else if (lower.endsWith('.htm') || lower.endsWith('.html')) priority = 2;
    else if (lower.endsWith('.xml') || lower.endsWith('.txt')) priority = 1;

    if (priority > 0 && uncompressedSize <= maxDecompressedBytes) {
      candidates.push({
        fileName,
        priority,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      });
    }
  }

  candidates.sort((a, b) => b.priority - a.priority);

  for (const entry of candidates) {
    if (
      entry.localHeaderOffset + 30 > buffer.length ||
      buffer.readUInt32LE(entry.localHeaderOffset) !== 0x04034b50
    ) {
      continue;
    }
    const localNameLen = buffer.readUInt16LE(entry.localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(entry.localHeaderOffset + 28);
    const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + entry.compressedSize > buffer.length) continue;

    const compressedSlice = buffer.subarray(dataStart, dataStart + entry.compressedSize);
    try {
      if (entry.compressionMethod === 0) {
        if (compressedSlice.byteLength <= maxDecompressedBytes) {
          return { fileName: entry.fileName, data: compressedSlice };
        }
      } else if (entry.compressionMethod === 8) {
        const data = await inflateRawAsync(compressedSlice, {
          maxOutputLength: maxDecompressedBytes,
        });
        return { fileName: entry.fileName, data };
      }
    } catch {
      continue;
    }
  }

  return null;
}

/** Dispatches extraction by magic bytes / content-type (PDF, ZIP, HTML/XML, plain text). */
export async function extractExcerptFromDocumentBuffer(
  buffer: Buffer,
  contentType: string | null,
  options: { maxDecompressedBytes?: number; maxExcerptChars?: number } = {},
): Promise<string | null> {
  if (buffer.byteLength === 0) return null;
  const maxDecompressedBytes = options.maxDecompressedBytes ?? DEFAULT_MAX_DECOMPRESSED_BYTES;
  const maxExcerptChars = options.maxExcerptChars ?? DEFAULT_MAX_EXCERPT_CHARS;

  const head = buffer.subarray(0, Math.min(buffer.length, 16));
  const headAscii = head.toString('latin1');
  const lowerCt = (contentType ?? '').toLowerCase();

  // ZIP archive (CVM RAD sometimes wraps PDF/HTML filings inside a ZIP)
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
    const inner = await extractBestDocumentFromZipBuffer(buffer, maxDecompressedBytes);
    if (!inner) return null;
    const innerCt = inner.fileName.toLowerCase().endsWith('.pdf')
      ? 'application/pdf'
      : inner.fileName.toLowerCase().endsWith('.txt')
        ? 'text/plain'
        : 'text/html';
    return extractExcerptFromDocumentBuffer(inner.data, innerCt, options);
  }

  // PDF document
  if (headAscii.includes('%PDF-') || lowerCt.includes('application/pdf')) {
    return extractTextFromPdfBuffer(buffer, { maxDecompressedBytes, maxExcerptChars });
  }

  // HTML / XML document
  const decoded = decodeTextBuffer(buffer, contentType);
  const trimmedStart = decoded.trimStart().slice(0, 128).toLowerCase();
  if (
    lowerCt.includes('html') ||
    lowerCt.includes('xml') ||
    trimmedStart.startsWith('<!doctype') ||
    trimmedStart.startsWith('<html') ||
    trimmedStart.startsWith('<?xml') ||
    trimmedStart.startsWith('<')
  ) {
    return extractTextFromHtmlOrXml(decoded, maxExcerptChars);
  }

  // Plain text
  return normalizeFilingExcerpt(decoded, maxExcerptChars);
}

function buildFnetDownloadFallbackUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.toLowerCase() !== 'fnet.bmfbovespa.com.br') return null;
    if (!parsed.pathname.includes('visualizarDocumento')) return null;
    const id = parsed.searchParams.get('id');
    if (!id || !/^\d+$/.test(id.trim())) return null;
    return `https://fnet.bmfbovespa.com.br/fnet/publico/baixarDocumento?id=${encodeURIComponent(id.trim())}`;
  } catch {
    return null;
  }
}

async function fetchSingleUrlExcerpt(
  url: string,
  options: FetchFilingDocumentOptions,
): Promise<string | null> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_DOCUMENT_FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
  const maxDecompressedBytes = options.maxDecompressedBytes ?? DEFAULT_MAX_DECOMPRESSED_BYTES;
  const maxExcerptChars = options.maxExcerptChars ?? DEFAULT_MAX_EXCERPT_CHARS;

  try {
    const { response } = await fetchWithSsrfRedirects(
      url,
      {
        method: 'GET',
        headers: {
          Accept: 'application/pdf,text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.7',
          'User-Agent': DOCUMENT_USER_AGENT,
        },
        signal: AbortSignal.timeout(timeoutMs),
      },
      {
        label: 'Corporate filing document URL',
        allowedDomains: ALLOWED_FILING_DOCUMENT_DOMAINS,
        maxRedirects: 4,
        ...(options.fetchImpl ? { fetchFn: options.fetchImpl } : {}),
        ...(options.dnsLookup ? { dnsLookup: options.dnsLookup } : {}),
      },
    );

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }

    const contentType = response.headers.get('content-type');
    const buffer = await readBoundedBuffer(response, maxBytes, { throwOnOverflow: false });
    return await extractExcerptFromDocumentBuffer(buffer, contentType, {
      maxDecompressedBytes,
      maxExcerptChars,
    });
  } catch {
    return null;
  }
}

/**
 * Best-effort SSRF-safe download and text extraction of an official CVM RAD or B3 FNET filing.
 * Never throws; returns `null` when the URL is outside the allowlist, times out, or is a scanned PDF.
 */
export async function fetchFilingDocumentExcerpt(
  sourceUrl: string | null | undefined,
  options: FetchFilingDocumentOptions = {},
): Promise<string | null> {
  if (!sourceUrl || !sourceUrl.trim()) return null;

  const primary = await fetchSingleUrlExcerpt(sourceUrl.trim(), options);
  if (primary && primary.length >= 160) {
    return primary;
  }

  // B3 FNET `visualizarDocumento` sometimes renders a minimal PDF viewer shell;
  // fall back to `baixarDocumento?id=<id>` to retrieve the raw PDF/XML content.
  const fnetFallback = buildFnetDownloadFallbackUrl(sourceUrl.trim());
  if (fnetFallback) {
    const fallbackExcerpt = await fetchSingleUrlExcerpt(fnetFallback, options);
    if (fallbackExcerpt) {
      return fallbackExcerpt;
    }
  }

  return primary;
}

/**
 * Enriches unstructured filing candidates (CVM IPE, B3 FNET) with bounded text excerpts
 * extracted from their official `sourceUrl`, deduplicating by URL and capping total fetches.
 */
export async function enrichCandidatesWithDocumentExcerpts(
  candidates: readonly DeduplicatedCandidate[],
  options: EnrichCandidatesDocumentOptions = {},
): Promise<DeduplicatedCandidate[]> {
  const maxDocuments = Math.max(0, options.maxDocuments ?? DEFAULT_MAX_DOCUMENT_FETCHES);
  const concurrency = Math.max(1, Math.min(3, options.concurrency ?? DEFAULT_DOCUMENT_FETCH_CONCURRENCY));

  if (maxDocuments === 0 || candidates.length === 0) {
    return [...candidates];
  }

  const urlsToFetch: string[] = [];
  const seenUrls = new Set<string>();

  for (const candidate of candidates) {
    if (candidate.isStructured) continue;
    if (candidate.documentExcerpt) continue;
    const url = candidate.sourceUrl?.trim();
    if (!url || seenUrls.has(url)) continue;

    try {
      const parsed = new URL(url);
      const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
      const allowed = Array.from(ALLOWED_FILING_DOCUMENT_DOMAINS).some(
        (domain) => host === domain || host.endsWith(`.${domain}`),
      );
      if (!allowed) continue;
    } catch {
      continue;
    }

    seenUrls.add(url);
    urlsToFetch.push(url);
    if (urlsToFetch.length >= maxDocuments) break;
  }

  if (urlsToFetch.length === 0) {
    return [...candidates];
  }

  const excerptsByUrl = new Map<string, string | null>();
  for (let i = 0; i < urlsToFetch.length; i += concurrency) {
    const slice = urlsToFetch.slice(i, i + concurrency);
    const results = await Promise.all(
      slice.map(async (url) => ({
        url,
        excerpt: await fetchFilingDocumentExcerpt(url, options),
      })),
    );
    for (const item of results) {
      excerptsByUrl.set(item.url, item.excerpt);
    }
  }

  return candidates.map((candidate) => {
    const url = candidate.sourceUrl?.trim();
    if (!url || candidate.documentExcerpt) return candidate;
    const excerpt = excerptsByUrl.get(url);
    return excerpt ? { ...candidate, documentExcerpt: excerpt } : candidate;
  });
}
