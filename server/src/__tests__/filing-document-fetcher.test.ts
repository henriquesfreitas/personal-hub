import { deflateRawSync, deflateSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  enrichCandidatesWithDocumentExcerpts,
  extractExcerptFromDocumentBuffer,
  extractTextFromHtmlOrXml,
  extractTextFromPdfBuffer,
  fetchFilingDocumentExcerpt,
} from '../services/corporate-events/filing-document-fetcher.js';
import type { DeduplicatedCandidate } from '../services/corporate-events/event-prefilter.js';

function buildZipWithSingleFile(fileName: string, contentBytes: Buffer): Buffer {
  const compressed = deflateRawSync(contentBytes);
  const nameBuf = Buffer.from(fileName, 'utf-8');

  const localHeader = Buffer.alloc(30 + nameBuf.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(8, 8);
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(contentBytes.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(localHeader, 30);

  const centralDirOffset = localHeader.length + compressed.length;
  const centralHeader = Buffer.alloc(46 + nameBuf.length);
  centralHeader.writeUInt32LE(0x02014b50, 0);
  centralHeader.writeUInt16LE(20, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(8, 10);
  centralHeader.writeUInt32LE(compressed.length, 20);
  centralHeader.writeUInt32LE(contentBytes.length, 24);
  centralHeader.writeUInt16LE(nameBuf.length, 28);
  centralHeader.writeUInt32LE(0, 42);
  nameBuf.copy(centralHeader, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralHeader.length, 12);
  eocd.writeUInt32LE(centralDirOffset, 16);

  return Buffer.concat([localHeader, compressed, centralHeader, eocd]);
}

function buildFlatePdfWithToUnicode(textContentStream: string, cmapContent?: string): Buffer {
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];

  if (cmapContent) {
    const compressedCmap = deflateSync(Buffer.from(cmapContent, 'latin1'));
    parts.push(
      Buffer.from(
        `1 0 obj\n<< /Length ${String(compressedCmap.length)} /Filter /FlateDecode >>\nstream\n`,
        'latin1',
      ),
      compressedCmap,
      Buffer.from('\nendstream\nendobj\n', 'latin1'),
    );
  }

  const compressedContent = deflateSync(Buffer.from(textContentStream, 'latin1'));
  parts.push(
    Buffer.from(
      `2 0 obj\n<< /Length ${String(compressedContent.length)} /Filter /FlateDecode >>\nstream\n`,
      'latin1',
    ),
    compressedContent,
    Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
  );

  return Buffer.concat(parts);
}

function makeCandidate(overrides: Partial<DeduplicatedCandidate> = {}): DeduplicatedCandidate {
  return {
    fingerprint: 'corp:inv-1:cvm_ipe:prot-1',
    investmentId: 'inv-1',
    ticker: 'EZTC3',
    sourceKey: 'cvm_ipe',
    sourceName: 'CVM Dados Abertos (IPE)',
    sourceUrl: 'https://www.rad.cvm.gov.br/ENET/frmDownloadDocumento.aspx?numSequencia=123',
    typeHint: 'INCORPORATION',
    isStructured: false,
    category: 'Assembleia',
    title: 'Assembleia — AGE — Reorganização Societária',
    rawDetails: 'Companhia: EZTEC | Assunto: Incorporação',
    eventDate: '2026-12-14',
    announcedAt: '2026-12-14T12:00:00.000Z',
    splitFactorHint: null,
    bonusRatioHint: null,
    bonusUnitCostHint: null,
    newTickerHint: null,
    externalProtocolId: 'prot-1',
    mergedSources: ['CVM Dados Abertos (IPE)'],
    ...overrides,
  };
}

describe('filing-document-fetcher', () => {
  it('extracts clean text from HTML/XML documents and strips scripts/styles', () => {
    const html = `
      <!doctype html>
      <html>
        <head><style>.hidden{display:none}</style><script>alert(1)</script></head>
        <body>
          <h1>Ata da Assembleia Geral Extraordinária — EZTEC</h1>
          <p>Foi aprovada a incorporação da subsidiária integral SPE Projeto Alfa pela Companhia, com patrimônio líquido contábil de R$ 42,5 milhões.</p>
          <p>Por se tratar de subsidiária integral, não haverá aumento de capital, emissão de novas ações, diluição acionária ou direito de recesso.</p>
        </body>
      </html>
    `;

    const excerpt = extractTextFromHtmlOrXml(html);
    expect(excerpt).toContain('incorporação da subsidiária integral SPE Projeto Alfa');
    expect(excerpt).toContain('não haverá aumento de capital');
    expect(excerpt).not.toContain('alert(1)');
    expect(excerpt).not.toContain('display:none');
  });

  it('extracts Portuguese text from FlateDecode PDF streams with literal strings and ToUnicode CMap', async () => {
    const cmap = [
      'beginbfchar',
      '<0001> <00E7>', // ç
      '<0002> <00E3>', // ã
      'endbfchar',
    ].join('\n');

    const stream = [
      'BT',
      '/F1 12 Tf',
      '(Ata da AGE: aprova) Tj <00010002> Tj (o do laudo de avalia) Tj <00010002> Tj (o de R$ 85 milhoes.) Tj',
      'T*',
      '[(Incorpora) -10 <00010002> (o da subsidiaria integral sem emissao de novas acoes e sem diluicao.)] TJ',
      'ET',
    ].join('\n');

    const pdf = buildFlatePdfWithToUnicode(stream, cmap);
    const extracted = await extractTextFromPdfBuffer(pdf);

    expect(extracted).toContain('aprovação do laudo de avaliação de R$ 85 milhoes.');
    expect(extracted).toContain('Incorporação da subsidiaria integral sem emissao de novas acoes');
  });

  it('extracts filing text from ZIP-wrapped HTML/PDF responses', async () => {
    const htmlBytes = Buffer.from(
      '<html><body><p>Fato Relevante: incorporação da subsidiária integral Beta Participações sem emissão de novas ações e sem alteração no ticker EZTC3.</p></body></html>',
      'latin1',
    );
    const zipBuffer = buildZipWithSingleFile('ata_age.htm', htmlBytes);

    const excerpt = await extractExcerptFromDocumentBuffer(zipBuffer, 'application/zip');
    expect(excerpt).toContain('Beta Participações');
    expect(excerpt).toContain('sem emissão de novas ações');
  });

  it('rejects non-text / scanned-image PDFs cleanly without returning garbage', async () => {
    const imageOnlyPdf = Buffer.from(
      '%PDF-1.4\n1 0 obj\n<< /Subtype /Image /Filter /DCTDecode /Length 12 >>\nstream\n\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\nendstream\nendobj\n%%EOF\n',
      'latin1',
    );
    expect(await extractTextFromPdfBuffer(imageOnlyPdf)).toBeNull();
  });

  it('blocks domains outside the official CVM/B3 allowlist and falls back to FNET baixarDocumento when visualizarDocumento is a viewer shell', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const dnsMock = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);

    // Disallowed domain returns null without calling fetch
    const blocked = await fetchFilingDocumentExcerpt('https://evil.example.com/filing.pdf', {
      fetchImpl: fetchMock,
      dnsLookup: dnsMock,
    });
    expect(blocked).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    // FNET visualizarDocumento returns thin JS viewer shell -> automatically retries baixarDocumento
    fetchMock
      .mockResolvedValueOnce(
        new Response('<html><body><div id="viewer">Loading...</div></body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          '<html><body><p>Consulta Formal: proposta de redução da taxa de administração de 1,00% para 0,85% ao ano e alteração da política de investimento do fundo.</p></body></html>',
          {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          },
        ),
      );

    const excerpt = await fetchFilingDocumentExcerpt(
      'https://fnet.bmfbovespa.com.br/fnet/publico/visualizarDocumento?id=999111',
      {
        fetchImpl: fetchMock,
        dnsLookup: dnsMock,
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('baixarDocumento?id=999111');
    expect(excerpt).toContain('redução da taxa de administração de 1,00% para 0,85%');
  });

  it('deduplicates document downloads by sourceUrl and skips structured candidates', async () => {
    const dnsMock = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        '<html><body><p>AGE aprovou a incorporação de SPE controlada 100% pela companhia, sem emissão de novas ações, sem diluição e sem alteração de ticker.</p></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      ),
    );

    const c1 = makeCandidate({ fingerprint: 'fp-1', ticker: 'EZTC3' });
    const c2 = makeCandidate({ fingerprint: 'fp-2', ticker: 'EZTC3' }); // same sourceUrl
    const structured = makeCandidate({
      fingerprint: 'fp-3',
      isStructured: true,
      sourceUrl: 'https://www.rad.cvm.gov.br/ENET/frmDownloadDocumento.aspx?numSequencia=999',
    });

    const enriched = await enrichCandidatesWithDocumentExcerpts([c1, c2, structured], {
      fetchImpl: fetchMock,
      dnsLookup: dnsMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(enriched[0]?.documentExcerpt).toContain('sem diluição');
    expect(enriched[1]?.documentExcerpt).toContain('sem diluição');
    expect(enriched[2]?.documentExcerpt).toBeUndefined();
  });
});
