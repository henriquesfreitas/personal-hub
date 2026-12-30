import { describe, expect, it } from 'vitest';
import {
  areSameConcursoDeterministically,
  buildDeterministicCanonicalKey,
  extractAgencyIdentity,
  mergeConcursoSources,
  normalizeConcursoCanonicalKey,
  normalizeConcursoUrl,
  stripHeadlineTail,
} from '../services/concursos/concurso-grouping.js';
import {
  buildMergedSyncUpdateData,
  mergeConcursoRecords,
  pickSurvivorConcurso,
  type MergeableConcursoRecord,
} from '../services/concursos/concurso-record-merger.js';

function makeRecord(overrides: Partial<MergeableConcursoRecord> = {}): MergeableConcursoRecord {
  const firstSeenAt = overrides.firstSeenAt ?? new Date('2026-12-13T12:00:00.000Z');
  return {
    id: 'c-1',
    fingerprint: 'sc:scgas-companhia-gas-santa-catarina-sc',
    canonicalKey: null,
    sourceFingerprints: ['sc:scgas-companhia-gas-santa-catarina-sc'],
    title: 'SCGÁS - SC abre concurso público com salários de até R$ 10,2 mil em Florianópolis',
    organization: 'SCGÁS - Companhia de Gás de Santa Catarina - SC',
    banca: 'IESES',
    status: 'OPEN',
    locationScope: 'SANTA_CATARINA',
    city: 'Florianópolis',
    state: 'SC',
    workMode: 'IN_PERSON',
    roles: ['Analista de Sistemas e Software'],
    educationRequirement: 'Nível Superior',
    acceptsSistemasInformacao: true,
    salaryText: 'R$ 4.188,65 a R$ 10.256,51',
    vacanciesText: '1 vaga para Analista de Sistemas e Software',
    registrationStart: null,
    registrationEnd: new Date('2027-01-15T00:00:00.000Z'),
    sourceName: 'PCI Concursos — Santa Catarina',
    sourceUrl: 'https://www.pciconcursos.com.br/noticias/scgas-sc-abre-concurso',
    sources: [
      {
        sourceName: 'PCI Concursos — Santa Catarina',
        sourceUrl: 'https://www.pciconcursos.com.br/noticias/scgas-sc-abre-concurso',
        firstSeenAt: firstSeenAt.toISOString(),
      },
    ],
    editalUrl: null,
    aiSummary: 'O concurso da SCGÁS oferece vaga em Florianópolis (SC).',
    aiConfidence: 'HIGH',
    firstSeenAt,
    lastSeenAt: firstSeenAt,
    missedFullRunsCount: 0,
    closedAt: null,
    notifiedOpenAt: new Date('2026-12-13T12:05:00.000Z'),
    notifiedUpcomingAt: null,
    notificationAt: new Date('2026-12-13T12:00:00.000Z'),
    notificationSeenAt: new Date('2026-12-14T10:00:00.000Z'),
    isFavorite: false,
    isDismissed: false,
    notes: null,
    ...overrides,
  };
}

describe('concurso grouping primitives', () => {
  it('canonicalizes portal URLs by normalizing scheme, www, trailing slash, hash, and tracking params', () => {
    expect(
      normalizeConcursoUrl('http://www.PCIConcursos.com.br/noticias/scgas/?utm_source=x&fbclid=1#top'),
    ).toBe('https://pciconcursos.com.br/noticias/scgas');
    expect(normalizeConcursoUrl('https://pciconcursos.com.br/noticias/scgas/')).toBe(
      'https://pciconcursos.com.br/noticias/scgas',
    );
    expect(normalizeConcursoUrl('javascript:alert(1)')).toBe('');
  });

  it('extracts stable agency acronyms and stems while stripping headline tails and avoiding generic/municipal collisions', () => {
    const pciFull = extractAgencyIdentity(
      'SCGÁS - Companhia de Gás de Santa Catarina - SC',
      'SCGÁS - SC abre concurso público com salários de até R$ 10,2 mil em Florianópolis',
      'SC',
    );
    const pciHeadline = extractAgencyIdentity(
      'SCGÁS - SC abre concurso público com salários de até R$ 10,2 mil em Florianópolis',
      'SCGÁS - SC abre concurso público com salários de até R$ 10,2 mil em Florianópolis',
      'SC',
    );
    const cnbShort = extractAgencyIdentity('SCGÁS', 'SCGÁS', 'SC');

    expect(pciFull.acronym).toBe('scgas');
    expect(pciHeadline.acronym).toBe('scgas');
    expect(cnbShort.acronym).toBe('scgas');

    const prefeituraA = extractAgencyIdentity('Prefeitura Municipal de Florianópolis - SC', '', 'SC');
    const prefeituraB = extractAgencyIdentity(
      'Prefeitura de Florianópolis - SC abre concurso com 50 vagas',
      '',
      'SC',
    );
    expect(prefeituraA.stem).toBe('prefeitura-florianopolis');
    expect(prefeituraB.stem).toBe('prefeitura-florianopolis');

    // Municipal shared acronym SAMAE must NOT match across different cities on acronym alone.
    const samaeTubarao = extractAgencyIdentity('SAMAE de Tubarão - SC', '', 'SC');
    const samaeBlumenau = extractAgencyIdentity('SAMAE de Blumenau - SC', '', 'SC');
    expect(samaeTubarao.acronym).toBeNull();
    expect(samaeBlumenau.acronym).toBeNull();
    expect(samaeTubarao.stem).toBe('samae-tubarao');
    expect(samaeBlumenau.stem).toBe('samae-blumenau');
  });

  it('normalizes canonical keys and rejects overly generic slugs', () => {
    expect(normalizeConcursoCanonicalKey('SC: SCGÁS')).toBe('sc:scgas');
    expect(normalizeConcursoCanonicalKey('br:SERPRO Nacional')).toBe('br:serpro');
    expect(normalizeConcursoCanonicalKey('sc:concurso')).toBeNull();
    expect(normalizeConcursoCanonicalKey('br:ti')).toBeNull();
    expect(
      buildDeterministicCanonicalKey({
        organization: 'SCGÁS - Companhia de Gás de Santa Catarina - SC',
        title: 'SCGÁS - SC abre concurso público',
        state: 'SC',
        locationScope: 'SANTA_CATARINA',
      }),
    ).toBe('sc:scgas');
  });

  it('matches identical URLs, acronyms, stems, and extended deadlines while guarding against false merges', () => {
    const scgasPci = makeRecord();
    const scgasCnb = makeRecord({
      id: 'c-2',
      fingerprint: 'sc:scgas',
      sourceFingerprints: ['sc:scgas'],
      title: 'Concurso SCGÁS',
      organization: 'SCGÁS',
      sourceName: 'Concursos no Brasil — Santa Catarina',
      sourceUrl: 'https://concursosnobrasil.com/concursos/sc/scgas/',
      sources: [
        {
          sourceName: 'Concursos no Brasil — Santa Catarina',
          sourceUrl: 'https://concursosnobrasil.com/concursos/sc/scgas/',
        },
      ],
      banca: null,
      registrationEnd: new Date('2027-01-30T00:00:00.000Z'), // +15 days prorrogação
    });
    expect(areSameConcursoDeterministically(scgasPci, scgasCnb)).toBe(true);

    // Different agencies (Banco do Brasil vs BB Tecnologia) must NOT merge.
    expect(
      areSameConcursoDeterministically(
        makeRecord({
          fingerprint: 'br:banco-brasil',
          sourceFingerprints: ['br:banco-brasil'],
          organization: 'Banco do Brasil',
          title: 'Banco do Brasil — Agente de Tecnologia',
          state: 'BR',
          city: null,
          locationScope: 'NACIONAL',
          sourceUrl: 'https://www.pciconcursos.com.br/noticias/bb',
          sources: [],
        }),
        makeRecord({
          fingerprint: 'br:bb-tecnologia-servicos',
          sourceFingerprints: ['br:bb-tecnologia-servicos'],
          organization: 'BB Tecnologia e Serviços',
          title: 'BB Tecnologia e Serviços — Analista de TI',
          state: 'BR',
          city: null,
          locationScope: 'NACIONAL',
          sourceUrl: 'https://www.pciconcursos.com.br/noticias/bbts',
          sources: [],
        }),
      ),
    ).toBe(false);

    // Conflicting bancas must NOT merge deterministically.
    expect(
      areSameConcursoDeterministically(
        scgasPci,
        makeRecord({
          id: 'c-3',
          fingerprint: 'sc:scgas-outro',
          sourceFingerprints: ['sc:scgas-outro'],
          banca: 'CEBRASPE',
          sourceUrl: 'https://concursosnobrasil.com/concursos/sc/scgas-2/',
          sources: [],
        }),
      ),
    ).toBe(false);

    // Deadlines > 45 days apart (distinct edital) must NOT merge.
    expect(
      areSameConcursoDeterministically(
        scgasPci,
        makeRecord({
          id: 'c-4',
          fingerprint: 'sc:scgas-later',
          sourceFingerprints: ['sc:scgas-later'],
          registrationEnd: new Date('2027-06-15T00:00:00.000Z'),
          sourceUrl: 'https://concursosnobrasil.com/concursos/sc/scgas-later/',
          sources: [],
        }),
      ),
    ).toBe(false);

    // Same agency > 180 days apart (next year's cycle) must NOT merge.
    expect(
      areSameConcursoDeterministically(
        makeRecord({
          registrationEnd: null,
          firstSeenAt: new Date('2026-01-10T12:00:00.000Z'),
          sourceUrl: 'https://www.pciconcursos.com.br/noticias/scgas-2026',
          sources: [],
        }),
        makeRecord({
          id: 'c-5',
          fingerprint: 'sc:scgas-2027',
          sourceFingerprints: ['sc:scgas-2027'],
          registrationEnd: null,
          firstSeenAt: new Date('2026-12-20T12:00:00.000Z'),
          sourceUrl: 'https://www.pciconcursos.com.br/noticias/scgas-2027',
          sources: [],
        }),
      ),
    ).toBe(false);
  });

  it('merges duplicate records while preserving favorites, notes, earliest firstSeenAt, sources, and notification markers', () => {
    const older = makeRecord({
      id: 'older',
      firstSeenAt: new Date('2026-12-13T12:00:00.000Z'),
      lastSeenAt: new Date('2026-12-13T12:00:00.000Z'),
      isFavorite: true,
      isDismissed: false,
      notes: 'Estudar IESES',
      roles: ['Analista de Sistemas e Software'],
      notifiedOpenAt: new Date('2026-12-13T12:05:00.000Z'),
      notificationSeenAt: new Date('2026-12-14T09:00:00.000Z'),
    });
    const newerDuplicate = makeRecord({
      id: 'newer',
      fingerprint: 'sc:scgas-analista-ti',
      sourceFingerprints: ['sc:scgas-analista-ti'],
      firstSeenAt: new Date('2026-12-20T12:00:00.000Z'),
      lastSeenAt: new Date('2026-12-20T12:00:00.000Z'),
      isFavorite: false,
      isDismissed: true, // user dismissed the duplicate clutter
      notes: 'Prova em Florianópolis',
      roles: ['Analista de Sistemas e Software', 'Engenheiro de Software'],
      educationRequirement: 'Nível Superior em TI / Sistemas de Informação',
      sourceName: 'PCI Concursos — Analista de TI',
      sourceUrl: 'https://www.pciconcursos.com.br/noticias/scgas-sc-abre-concurso',
      sources: [
        {
          sourceName: 'PCI Concursos — Analista de TI',
          sourceUrl: 'https://www.pciconcursos.com.br/noticias/scgas-sc-abre-concurso',
          firstSeenAt: '2026-12-20T12:00:00.000Z',
        },
      ],
      notifiedOpenAt: null,
      notificationSeenAt: new Date('2026-12-20T13:00:00.000Z'),
    });

    const survivor = pickSurvivorConcurso([newerDuplicate, older]);
    expect(survivor.id).toBe('older');

    const merged = mergeConcursoRecords(survivor, [newerDuplicate]);
    expect(merged.firstSeenAt.toISOString()).toBe('2026-12-13T12:00:00.000Z');
    expect(merged.lastSeenAt.toISOString()).toBe('2026-12-20T12:00:00.000Z');
    expect(merged.isFavorite).toBe(true);
    expect(merged.isDismissed).toBe(false);
    expect(merged.notes).toBe('Estudar IESES\n---\nProva em Florianópolis');
    expect(merged.roles).toEqual(['Analista de Sistemas e Software', 'Engenheiro de Software']);
    expect(merged.sourceFingerprints).toEqual([
      'sc:scgas-companhia-gas-santa-catarina-sc',
      'sc:scgas-analista-ti',
    ]);
    expect(merged.sources).toHaveLength(2);
    expect(merged.sourceName).toBe('PCI Concursos — Santa Catarina + PCI Concursos — Analista de TI');
    expect(merged.notifiedOpenAt?.toISOString()).toBe('2026-12-13T12:05:00.000Z');
    expect(merged.notificationSeenAt?.toISOString()).toBe('2026-12-20T13:00:00.000Z');
    expect(merged.canonicalKey).toBe('sc:scgas');
  });

  it('deduplicates identical source entries by canonical URL and sourceName', () => {
    const merged = mergeConcursoSources(
      [
        {
          sourceName: 'PCI Concursos — Santa Catarina',
          sourceUrl: 'https://www.pciconcursos.com.br/noticias/scgas/',
          firstSeenAt: '2026-12-13T12:00:00.000Z',
        },
      ],
      [
        {
          sourceName: 'PCI Concursos — Santa Catarina',
          sourceUrl: 'http://pciconcursos.com.br/noticias/scgas?utm_source=test',
          firstSeenAt: '2026-12-20T12:00:00.000Z',
        },
      ],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]?.firstSeenAt).toBe('2026-12-13T12:00:00.000Z');
  });

  it('does not truncate agencies containing "Pública" and rejects generic/municipal canonical keys and stems', () => {
    expect(stripHeadlineTail('Defensoria Pública do Estado de Santa Catarina')).toBe(
      'Defensoria Pública do Estado de Santa Catarina',
    );
    expect(stripHeadlineTail('Fundação Pública de Saúde de Itajaí')).toBe(
      'Fundação Pública de Saúde de Itajaí',
    );
    expect(stripHeadlineTail('CIASC publica edital de concurso público com 10 vagas')).toBe('CIASC');

    expect(normalizeConcursoCanonicalKey('sc:samae')).toBeNull();
    expect(normalizeConcursoCanonicalKey('sc:defensoria')).toBeNull();

    const dpeSc = makeRecord({
      id: 'dpe-sc',
      fingerprint: 'sc:defensoria-publica-sc',
      sourceFingerprints: ['sc:defensoria-publica-sc'],
      title: 'Defensoria Pública do Estado de Santa Catarina',
      organization: 'Defensoria Pública do Estado de Santa Catarina',
      state: 'SC',
      city: 'Florianópolis',
      locationScope: 'SANTA_CATARINA',
      sourceUrl: 'https://www.pciconcursos.com.br/noticias/dpe-sc',
      sources: [],
    });
    const dpu = makeRecord({
      id: 'dpu',
      fingerprint: 'br:defensoria-publica-uniao',
      sourceFingerprints: ['br:defensoria-publica-uniao'],
      title: 'Defensoria Pública da União',
      organization: 'Defensoria Pública da União',
      state: 'BR',
      city: null,
      locationScope: 'NACIONAL',
      sourceUrl: 'https://www.pciconcursos.com.br/noticias/dpu',
      sources: [],
    });
    expect(areSameConcursoDeterministically(dpeSc, dpu)).toBe(false);
  });

  it('never downgrades an already-OPEN concurso to UPCOMING or clobbers higher-confidence fields', () => {
    const existingOpen = makeRecord({
      status: 'OPEN',
      aiConfidence: 'HIGH',
      title: 'SCGÁS - SC abre concurso público com salários de até R$ 10,2 mil',
      sourceUrl: 'https://www.pciconcursos.com.br/noticias/scgas',
    });

    const result = buildMergedSyncUpdateData(
      existingOpen,
      {
        fingerprint: 'sc:scgas',
        sourceFingerprints: ['sc:scgas'],
        primarySourceKey: 'cnb_sc',
        sourceKeys: ['cnb_sc'],
        sourceName: 'Concursos no Brasil — Santa Catarina',
        sourceUrl: 'https://concursosnobrasil.com/concursos/sc/scgas/',
        sources: [
          {
            sourceName: 'Concursos no Brasil — Santa Catarina',
            sourceUrl: 'https://concursosnobrasil.com/concursos/sc/scgas/',
          },
        ],
        title: 'Concurso SCGÁS Previsto',
        organization: 'SCGÁS',
        state: 'SC',
        city: null,
        statusHint: 'UPCOMING',
        snippet: 'Previsto',
        salaryText: null,
        vacanciesText: null,
        registrationEndHint: null,
        bancaHint: null,
        detailText: null,
        editalUrl: null,
      },
      {
        fingerprint: 'sc:scgas',
        canonicalKey: 'sc:scgas',
        mergeIntoConcursoId: existingOpen.id,
        matches: true,
        confidence: 'MEDIUM',
        status: 'UPCOMING',
        locationScope: 'SANTA_CATARINA',
        city: null,
        state: 'SC',
        workMode: 'UNSPECIFIED',
        roles: ['Analista de TI'],
        banca: null,
        educationRequirement: null,
        acceptsSistemasInformacao: true,
        salaryText: null,
        vacanciesText: null,
        registrationStart: null,
        registrationEnd: null,
        editalUrl: null,
        summary: 'Previsto.',
      },
      'UPCOMING',
      new Date('2026-12-30T12:00:00.000Z'),
    );

    expect(result.finalStatus).toBe('OPEN');
    expect(result.updateData.status).toBe('OPEN');
    expect(result.updateData.title).toBe(existingOpen.title);
    expect(result.finalSourceUrl).toBe(existingOpen.sourceUrl);
    expect(result.updateData.aiConfidence).toBe('HIGH');
    expect(result.mergedSources).toHaveLength(2);
    expect(result.mergedFingerprints).toContain('sc:scgas');
  });
});
