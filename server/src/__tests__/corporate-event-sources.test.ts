import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { fetchYahooSplitCandidates } from '../services/corporate-events/sources/yahoo-splits-source.js';
import {
  encodeB3SupplementPayload,
  fetchB3SupplementCandidates,
  parseB3SupplementRecords,
} from '../services/corporate-events/sources/b3-supplement-source.js';
import {
  extractCsvFromZipBuffer,
  fetchCvmIpeCandidates,
} from '../services/corporate-events/sources/cvm-ipe-source.js';
import {
  fetchB3FnetCandidates,
  matchFnetFundByTradingName,
} from '../services/corporate-events/sources/b3-fnet-source.js';
import type { MonitoredInvestmentTarget } from '../types/corporate-event.js';

function makeTarget(overrides: Partial<MonitoredInvestmentTarget> = {}): MonitoredInvestmentTarget {
  return {
    id: 'inv-1',
    ticker: 'ITUB3',
    sector: 'Bancos',
    cvmCode: '19348',
    cnpj: '60872504000123',
    monitorCorporateEvents: false,
    positionQuantity: 100,
    positionAveragePrice: 30,
    targetBuyPrice: null,
    targetSellPrice: null,
    targetBuyQuantity: null,
    targetSellQuantity: null,
    existingOrders: [],
    ...overrides,
  };
}

/** Builds a valid single-entry deflated ZIP archive buffer in memory for testing CVM IPE extraction. */
function buildTestZip(fileName: string, contentBytes: Buffer): Buffer {
  const compressed = deflateRawSync(contentBytes);
  const nameBuf = Buffer.from(fileName, 'utf-8');

  const localHeader = Buffer.alloc(30 + nameBuf.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0, 6);
  localHeader.writeUInt16LE(8, 8); // Deflate
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(contentBytes.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);
  localHeader.writeUInt16LE(0, 28);
  nameBuf.copy(localHeader, 30);

  const centralDirOffset = localHeader.length + compressed.length;
  const centralHeader = Buffer.alloc(46 + nameBuf.length);
  centralHeader.writeUInt32LE(0x02014b50, 0);
  centralHeader.writeUInt16LE(20, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(0, 8);
  centralHeader.writeUInt16LE(8, 10);
  centralHeader.writeUInt32LE(compressed.length, 20);
  centralHeader.writeUInt32LE(contentBytes.length, 24);
  centralHeader.writeUInt16LE(nameBuf.length, 28);
  centralHeader.writeUInt16LE(0, 30);
  centralHeader.writeUInt16LE(0, 32);
  centralHeader.writeUInt32LE(0, 42); // Local header offset
  nameBuf.copy(centralHeader, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralHeader.length, 12);
  eocd.writeUInt32LE(centralDirOffset, 16);

  return Buffer.concat([localHeader, compressed, centralHeader, eocd]);
}

describe('Yahoo splits source', () => {
  it('parses split and reverse-split events accurately', async () => {
    const targets = [
      makeTarget({ id: 'inv-1', ticker: 'WEGE3' }),
      makeTarget({ id: 'inv-2', ticker: 'OIBR3' }),
    ];

    const result = await fetchYahooSplitCandidates(targets, {
      fetchSplitEventsImpl: vi.fn(async (symbol: string) => {
        if (symbol === 'WEGE3.SA') {
          return [{ date: '2026-12-10', numerator: 2, denominator: 1, splitRatio: '2:1' }];
        }
        return [{ date: '2026-12-12', numerator: 1, denominator: 10, splitRatio: '1:10' }];
      }),
    });

    expect(result.status).toBe('OK');
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0]?.typeHint).toBe('SPLIT');
    expect(result.candidates[0]?.splitFactorHint).toBe(2);
    expect(result.candidates[1]?.typeHint).toBe('REVERSE_SPLIT');
    expect(result.candidates[1]?.splitFactorHint).toBe(0.1);
  });
});

describe('B3 supplement source', () => {
  it('encodes Base64 payload, caches cvmCode/cnpj, and parses stockDividends', async () => {
    const decoded = JSON.parse(
      Buffer.from(encodeB3SupplementPayload('ITUB'), 'base64').toString('utf-8'),
    ) as { issuingCompany: string; language: string };
    expect(decoded).toEqual({ issuingCompany: 'ITUB', language: 'pt-br' });

    const target = makeTarget({ cvmCode: null, cnpj: null });
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            codeCVM: '019348',
            cnpj: '60.872.504/0001-23',
            issuingCompany: 'ITUB',
            stockDividends: [
              {
                label: 'BONIFICAÇÃO',
                factor: '10,00',
                approvedOn: '05/12/2026',
                lastDatePrior: '15/12/2026',
                remarks: 'Custo atribuído R$ 22,50 por ação',
              },
              {
                label: 'DESDOBRAMENTO',
                factor: '100,00',
                approvedOn: '01/01/2020',
                lastDatePrior: '10/01/2020',
              },
            ],
          },
        ]),
        { status: 200 },
      ),
    );

    const result = await fetchB3SupplementCandidates([target], {
      todayIso: '2026-12-18',
      lookbackDays: 30,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.status).toBe('OK');
    expect(result.metadataUpdates).toEqual([
      { investmentId: 'inv-1', cvmCode: '19348', cnpj: '60872504000123' },
    ]);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.typeHint).toBe('BONUS');
    expect(result.candidates[0]?.bonusRatioHint).toBe(0.1);
    expect(result.candidates[0]?.bonusUnitCostHint).toBe(22.5);
    expect(result.candidates[0]?.eventDate).toBe('2026-12-15');
  });

  it('unwraps double-encoded JSON strings, ignores codeCVM "0", and extracts tradingName', async () => {
    expect(parseB3SupplementRecords('')).toEqual([]);
    expect(parseB3SupplementRecords(JSON.stringify([{ codeCVM: '0', tradingName: 'FII KINEA  ' }]))).toEqual([
      { codeCVM: '0', tradingName: 'FII KINEA  ' },
    ]);

    const fiiTarget = makeTarget({
      id: 'inv-fii',
      ticker: 'KNRI11',
      sector: 'FIIs — Tijolo',
      cvmCode: null,
      cnpj: null,
    });
    const doubleEncodedBody = JSON.stringify(
      JSON.stringify([
        {
          codeCVM: '0',
          tradingName: 'FII KINEA   ',
          stockDividends: [],
        },
      ]),
    );

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(doubleEncodedBody, { status: 200 }));

    const result = await fetchB3SupplementCandidates([fiiTarget], {
      todayIso: '2026-12-18',
      lookbackDays: 30,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.status).toBe('OK');
    expect(result.metadataUpdates).toEqual([
      { investmentId: 'inv-fii', tradingName: 'FII KINEA' },
    ]);
  });
});

describe('CVM IPE source', () => {
  it('extracts Windows-1252 CSV from ZIP and filters high-signal filings for monitored cvmCodes', async () => {
    const csvLines = [
      'CNPJ_Companhia;Nome_Companhia;Codigo_CVM;Data_Referencia;Categoria;Tipo;Especie;Assunto;Data_Entrega;Protocolo_Entrega;Link_Download',
      '60.872.504/0001-23;ITAU UNIBANCO;19348;2026-12-15;Fato Relevante;Fato Relevante;;Incorporação e mudança de ticker;2026-12-16;IPE-001;https://www.rad.cvm.gov.br/doc/1',
      '60.872.504/0001-23;ITAU UNIBANCO;19348;2026-12-15;Aviso aos Acionistas;Dividendos;;Pagamento de JCP;2026-12-16;IPE-002;https://www.rad.cvm.gov.br/doc/2',
      '99.999.999/0001-99;OUTRA CIA;99999;2026-12-15;Fato Relevante;Fato Relevante;;Outro ativo;2026-12-16;IPE-003;https://www.rad.cvm.gov.br/doc/3',
    ].join('\n');

    // Encode as Latin-1/Windows-1252 bytes
    const zipBuffer = buildTestZip('ipe_cia_aberta_2026.csv', Buffer.from(csvLines, 'latin1'));
    expect(await extractCsvFromZipBuffer(zipBuffer)).toContain('Incorporação');

    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(new Uint8Array(zipBuffer), { status: 200 }),
    );

    const result = await fetchCvmIpeCandidates([makeTarget()], {
      todayIso: '2026-12-20',
      lookbackDays: 14,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.status).toBe('OK');
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.typeHint).toBe('INCORPORATION');
    expect(result.candidates[0]?.externalProtocolId).toBe('IPE-001');
    expect(result.candidates[0]?.sourceUrl).toBe('https://www.rad.cvm.gov.br/doc/1');
  });
});

describe('B3 Fundos.NET (FNET) source', () => {
  it('matches listarFundos strictly by exact nomePregao prefix to avoid fund collisions', () => {
    const results = [
      { id: 13536, text: 'FII KINEAFOF - FUNDO DE FUNDOS KINEA' },
      { id: 21192, text: 'FII KINEA SC - KINEA SECURITIES FII' },
      { id: 21189, text: 'FII KINEA - KINEA RENDA IMOBILIÁRIA FII' },
    ];
    expect(matchFnetFundByTradingName(results, 'FII KINEA')).toBe('21189');
    expect(matchFnetFundByTradingName(results, 'FII KINEA SC')).toBe('21192');
    expect(matchFnetFundByTradingName(results, 'FII UNKNOWN')).toBeNull();
  });

  it('resolves exact idFundo from B3 tradingName, fetches active newest filings, and excludes routine/cancelled rows', async () => {
    const fiiTarget = makeTarget({
      id: 'inv-fii',
      ticker: 'KNRI11',
      sector: 'FIIs — Tijolo',
      cvmCode: null,
      cnpj: null,
      tradingName: 'FII KINEA',
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: [
              { id: 13536, text: 'FII KINEAFOF - FUNDO DE FUNDOS KINEA' },
              { id: 21189, text: 'FII KINEA - KINEA RENDA IMOBILIÁRIA FII' },
            ],
            more: false,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 55501,
                descricaoFundo: 'KINEA RENDA IMOBILIARIA FII',
                nomePregao: 'FII KINEA',
                cnpjFundo: '12.005.956/0001-65',
                categoriaDocumento: 'Assembleia',
                tipoDocumento: 'Edital de Convocação',
                assuntos: 'Consulta Formal — 8ª Emissão / Subscrição de Cotas',
                dataReferencia: '15/12/2026',
                dataEntrega: '16/12/2026',
                situacaoDocumento: 'A',
                status: 'AC',
              },
              {
                id: 55502,
                descricaoFundo: 'KINEA RENDA IMOBILIARIA FII',
                nomePregao: 'FII KINEA',
                cnpjFundo: '12.005.956/0001-65',
                categoriaDocumento: 'Aviso aos Cotistas',
                tipoDocumento: 'Rendimentos e Amortizações',
                assunto: 'Distribuição de rendimentos mensais',
                dataReferencia: '15/12/2026',
                dataEntrega: '16/12/2026',
                situacaoDocumento: 'A',
                status: 'AC',
              },
              {
                id: 55503,
                descricaoFundo: 'KINEA RENDA IMOBILIARIA FII',
                nomePregao: 'FII KINEA',
                categoriaDocumento: 'Fato Relevante',
                tipoDocumento: 'Fato Relevante',
                dataReferencia: '15/12/2026',
                dataEntrega: '16/12/2026',
                situacaoDocumento: 'C',
                status: 'CC',
              },
              {
                id: 55504,
                descricaoFundo: 'OUTRO FUNDO FII',
                nomePregao: 'FII OUTRO',
                categoriaDocumento: 'Fato Relevante',
                tipoDocumento: 'Fato Relevante',
                dataReferencia: '15/12/2026',
                dataEntrega: '16/12/2026',
                situacaoDocumento: 'A',
                status: 'AC',
              },
            ],
          }),
          { status: 200 },
        ),
      );

    const result = await fetchB3FnetCandidates([fiiTarget], {
      todayIso: '2026-12-20',
      lookbackDays: 14,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const searchUrl = String(fetchMock.mock.calls[1]?.[0] ?? '');
    expect(searchUrl).toContain('idFundo=21189');
    expect(searchUrl).toContain('o%5B0%5D%5BdataEntrega%5D=desc');
    expect(searchUrl).toContain('situacao=A');
    expect(searchUrl).not.toContain('descricaoFundo=');
    expect(searchUrl).not.toContain('tipoFundo=');

    expect(result.status).toBe('OK');
    expect(result.metadataUpdates).toEqual([
      { investmentId: 'inv-fii', cnpj: '12005956000165' },
    ]);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.typeHint).toBe('SUBSCRIPTION');
    expect(result.candidates[0]?.sourceUrl).toContain('visualizarDocumento?id=55501');
  });

  it('queries directly by cnpjFundo when cached and skips unresolved funds without unfiltered requests', async () => {
    const resolvedByCnpj = makeTarget({
      id: 'inv-etf',
      ticker: 'IVVB11',
      sector: 'ETFs',
      cvmCode: null,
      cnpj: '19909560000191',
    });
    const unresolvedFund = makeTarget({
      id: 'inv-unknown',
      ticker: 'GPCA11',
      sector: 'Renda Fixa — ETF',
      cvmCode: null,
      cnpj: null,
      tradingName: null,
    });

    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [] }), { status: 200 }),
    );

    const result = await fetchB3FnetCandidates([resolvedByCnpj, unresolvedFund], {
      todayIso: '2026-12-20',
      lookbackDays: 14,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const searchUrl = String(fetchMock.mock.calls[0]?.[0] ?? '');
    expect(searchUrl).toContain('cnpjFundo=19909560000191');
    expect(searchUrl).not.toContain('descricaoFundo=');
    expect(result.status).toBe('OK');
  });
});
