import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../generated/prisma/client.js';
import { runConcursoSearch } from '../services/concursos/concurso-sync-service.js';
import type { SourceScrapeResult } from '../services/concursos/types.js';

interface StoredConcurso {
  id: string;
  fingerprint: string;
  canonicalKey?: string | null;
  sourceFingerprints?: string[];
  title: string;
  organization: string;
  banca?: string | null;
  status: 'OPEN' | 'UPCOMING' | 'CLOSED';
  locationScope: 'SANTA_CATARINA' | 'REMOTE' | 'NACIONAL';
  city: string | null;
  state: string | null;
  workMode: 'IN_PERSON' | 'HYBRID' | 'REMOTE' | 'UNSPECIFIED';
  roles?: string[];
  educationRequirement?: string | null;
  salaryText: string | null;
  vacanciesText?: string | null;
  registrationEnd: Date | null;
  sourceName?: string;
  sourceUrl: string;
  sources?: unknown;
  aiSummary: string | null;
  aiConfidence: string | null;
  firstSeenAt?: Date;
  lastSeenAt?: Date;
  missedFullRunsCount: number;
  closedAt: Date | null;
  notifiedOpenAt: Date | null;
  notifiedUpcomingAt: Date | null;
  notificationAt?: Date | null;
  notificationSeenAt?: Date | null;
  isFavorite?: boolean;
  isDismissed?: boolean;
  notes?: string | null;
}

function makeFakeDb(initialConcursos: StoredConcurso[] = []) {
  const concursos = [...initialConcursos];
  let createdRunUpdate: Record<string, unknown> | null = null;
  const sourceLogsCreated: unknown[] = [];

  const db = {
    $transaction: vi.fn().mockImplementation(async <T>(fn: (tx: unknown) => Promise<T>) => fn(db)),
    concursoSearchRun: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 'run-1', startedAt: new Date('2026-12-14T12:00:00Z') }),
      update: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        createdRunUpdate = data;
        return { id: 'run-1', ...data };
      }),
    },
    concursoSearchSourceLog: {
      createMany: vi.fn().mockImplementation(async ({ data }: { data: unknown[] }) => {
        sourceLogsCreated.push(...data);
        return { count: data.length };
      }),
    },
    concurso: {
      findMany: vi.fn().mockImplementation(async (args?: { where?: { status?: string } }) => {
        if (args?.where?.status === 'OPEN') {
          return concursos.filter((c) => c.status === 'OPEN');
        }
        return concursos;
      }),
      create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        const record: StoredConcurso = {
          id: `concurso-${String(concursos.length + 1)}`,
          fingerprint: String(data['fingerprint']),
          canonicalKey: (data['canonicalKey'] as string | null) ?? null,
          sourceFingerprints: (data['sourceFingerprints'] as string[] | undefined) ?? [String(data['fingerprint'])],
          title: String(data['title']),
          organization: String(data['organization']),
          banca: (data['banca'] as string | null) ?? null,
          status: data['status'] as StoredConcurso['status'],
          locationScope: data['locationScope'] as StoredConcurso['locationScope'],
          city: (data['city'] as string | null) ?? null,
          state: (data['state'] as string | null) ?? null,
          workMode: (data['workMode'] as StoredConcurso['workMode']) ?? 'UNSPECIFIED',
          roles: (data['roles'] as string[] | undefined) ?? [],
          educationRequirement: (data['educationRequirement'] as string | null) ?? null,
          salaryText: (data['salaryText'] as string | null) ?? null,
          vacanciesText: (data['vacanciesText'] as string | null) ?? null,
          registrationEnd: (data['registrationEnd'] as Date | null) ?? null,
          sourceName: (data['sourceName'] as string | undefined) ?? '',
          sourceUrl: String(data['sourceUrl']),
          sources: data['sources'],
          aiSummary: (data['aiSummary'] as string | null) ?? null,
          aiConfidence: (data['aiConfidence'] as string | null) ?? null,
          firstSeenAt: (data['firstSeenAt'] as Date | undefined) ?? new Date('2026-12-14T12:00:00Z'),
          lastSeenAt: (data['lastSeenAt'] as Date | undefined) ?? new Date('2026-12-14T12:00:00Z'),
          missedFullRunsCount: 0,
          closedAt: (data['closedAt'] as Date | null) ?? null,
          notifiedOpenAt: null,
          notifiedUpcomingAt: null,
          notificationAt: (data['notificationAt'] as Date | null) ?? null,
          notificationSeenAt: (data['notificationSeenAt'] as Date | null) ?? null,
        };
        concursos.push(record);
        return record;
      }),
      update: vi.fn().mockImplementation(async ({ where, data }: { where: { id: string }; data: Partial<StoredConcurso> }) => {
        const target = concursos.find((c) => c.id === where.id)!;
        Object.assign(target, data);
        return target;
      }),
      deleteMany: vi.fn().mockImplementation(async ({ where }: { where: { id?: { in?: string[] } } }) => {
        const ids = where.id?.in ?? [];
        let deleted = 0;
        for (let i = concursos.length - 1; i >= 0; i -= 1) {
          if (ids.includes(concursos[i]!.id)) {
            concursos.splice(i, 1);
            deleted += 1;
          }
        }
        return { count: deleted };
      }),
      updateMany: vi.fn().mockImplementation(async ({ where, data }: { where: Record<string, unknown>; data: Partial<StoredConcurso> }) => {
        let count = 0;
        for (const item of concursos) {
          if (where['status'] === 'OPEN' && where['registrationEnd']) {
            const ltDate = (where['registrationEnd'] as { lt: Date }).lt;
            if (item.status === 'OPEN' && item.registrationEnd && item.registrationEnd < ltDate) {
              Object.assign(item, data);
              count += 1;
            }
          } else if (where['id'] && typeof where['id'] === 'object' && 'in' in where['id']) {
            const ids = (where['id'] as { in: string[] }).in;
            if (ids.includes(item.id)) {
              Object.assign(item, data);
              count += 1;
            }
          }
        }
        return { count };
      }),
    },
  };

  return {
    db: db as unknown as PrismaClient,
    concursos,
    sourceLogsCreated,
    getRunUpdate: () => createdRunUpdate,
  };
}

describe('runConcursoSearch', () => {
  it('persists new concursos, transitions UPCOMING->OPEN, closes expired ones, and records source logs', async () => {
    const upcomingExisting: StoredConcurso = {
      id: 'existing-upcoming',
      fingerprint: 'sc:ciasc',
      title: 'CIASC - SC',
      organization: 'CIASC',
      status: 'UPCOMING',
      locationScope: 'SANTA_CATARINA',
      city: 'Florianópolis',
      state: 'SC',
      workMode: 'HYBRID',
      salaryText: null,
      registrationEnd: null,
      sourceUrl: 'https://www.pciconcursos.com.br/noticias/ciasc',
      aiSummary: 'Previsto',
      aiConfidence: 'HIGH',
      missedFullRunsCount: 0,
      closedAt: null,
      notifiedOpenAt: null,
      notifiedUpcomingAt: new Date('2026-12-01T12:00:00Z'),
      notificationAt: new Date('2026-12-01T12:00:00Z'),
      notificationSeenAt: new Date('2026-12-02T12:00:00Z'),
    };
    const expiredExisting: StoredConcurso = {
      id: 'existing-expired',
      fingerprint: 'sc:antigo',
      title: 'Antigo - SC',
      organization: 'Antigo',
      status: 'OPEN',
      locationScope: 'SANTA_CATARINA',
      city: 'Tubarão',
      state: 'SC',
      workMode: 'IN_PERSON',
      salaryText: null,
      registrationEnd: new Date('2026-12-10T00:00:00.000Z'),
      sourceUrl: 'https://www.pciconcursos.com.br/noticias/antigo',
      aiSummary: 'Aberto antes',
      aiConfidence: 'HIGH',
      missedFullRunsCount: 0,
      closedAt: null,
      notifiedOpenAt: new Date('2026-12-01T12:00:00Z'),
      notifiedUpcomingAt: null,
    };

    const { db, concursos, sourceLogsCreated } = makeFakeDb([upcomingExisting, expiredExisting]);

    const scrapeSourcesImpl = vi.fn<() => Promise<SourceScrapeResult[]>>().mockResolvedValue([
      {
        sourceKey: 'pci_sc',
        sourceName: 'PCI Concursos — Santa Catarina',
        sourceUrl: 'https://www.pciconcursos.com.br/concursos/sul/',
        status: 'OK',
        httpStatus: 200,
        itemsScraped: 2,
        candidatesMatched: 0,
        detailPagesFetched: 0,
        detailPagesFailed: 0,
        durationMs: 120,
        warningMessage: null,
        errorMessage: null,
        items: [
          {
            sourceKey: 'pci_sc',
            sourceName: 'PCI Concursos — Santa Catarina',
            sourceUrl: 'https://www.pciconcursos.com.br/concursos/sul/',
            title: 'CIASC - SC',
            organization: 'CIASC',
            detailUrl: 'https://www.pciconcursos.com.br/noticias/ciasc',
            state: 'SC',
            city: 'Florianópolis',
            statusHint: 'OPEN',
            snippet: 'Analista de TI - R$ 10.000,00',
            salaryText: 'R$ 10.000,00',
            vacanciesText: '4 vagas',
            registrationEndHint: '2027-01-20',
            bancaHint: 'FEPESE',
          },
          {
            sourceKey: 'pci_sc',
            sourceName: 'PCI Concursos — Santa Catarina',
            sourceUrl: 'https://www.pciconcursos.com.br/concursos/sul/',
            title: 'Prefeitura de Tubarão - SC',
            organization: 'Prefeitura de Tubarão',
            detailUrl: 'https://www.pciconcursos.com.br/noticias/tubarao',
            state: 'SC',
            city: 'Tubarão',
            statusHint: 'OPEN',
            snippet: 'Analista de Sistemas - Sistemas de Informação',
            salaryText: 'R$ 8.500,00',
            vacanciesText: '2 vagas',
            registrationEndHint: '2027-01-30',
            bancaHint: null,
          },
        ],
      },
    ]);

    const detailFetch = vi.fn().mockImplementation(async () =>
      new Response('<article>Edital TI Sistemas de Informação</article>', { status: 200 }),
    );
    const verifyCandidatesImpl = vi.fn().mockResolvedValue({
      provider: 'gemini',
      modelUsed: 'gemini-3.5-flash-lite',
      aiStatus: 'OK',
      aiErrorMessage: null,
      limitations: [],
      decisions: new Map([
        [
          'sc:ciasc',
          {
            fingerprint: 'sc:ciasc',
            matches: true,
            confidence: 'HIGH',
            status: 'OPEN',
            locationScope: 'SANTA_CATARINA',
            city: 'Florianópolis',
            state: 'SC',
            workMode: 'HYBRID',
            roles: ['Analista de TI'],
            banca: 'FEPESE',
            educationRequirement: 'Superior em TI / Sistemas de Informação',
            acceptsSistemasInformacao: true,
            salaryText: 'R$ 10.000,00',
            vacanciesText: '4 vagas',
            registrationStart: null,
            registrationEnd: '2027-01-20',
            editalUrl: null,
            summary: 'CIASC abriu inscrições.',
          },
        ],
        [
          'sc:prefeitura-tubarao',
          {
            fingerprint: 'sc:prefeitura-tubarao',
            matches: true,
            confidence: 'HIGH',
            status: 'OPEN',
            locationScope: 'SANTA_CATARINA',
            city: 'Tubarão',
            state: 'SC',
            workMode: 'IN_PERSON',
            roles: ['Analista de Sistemas'],
            banca: null,
            educationRequirement: 'Sistemas de Informação',
            acceptsSistemasInformacao: true,
            salaryText: 'R$ 8.500,00',
            vacanciesText: '2 vagas',
            registrationStart: null,
            registrationEnd: '2027-01-30',
            editalUrl: null,
            summary: 'Vaga em Tubarão/SC.',
          },
        ],
      ]),
    });

    const summary = await runConcursoSearch(db, {
      trigger: 'SCHEDULED',
      notifyTelegram: false,
      now: new Date('2026-12-14T12:00:00Z'),
      fetchImpl: detailFetch,
      dnsLookup: vi.fn().mockResolvedValue([{ address: '104.21.10.20', family: 4 }]),
      scrapeSourcesImpl,
      verifyCandidatesImpl,
    });

    expect(summary.status).toBe('SUCCESS');
    expect(summary.newFoundCount).toBe(1);
    expect(summary.reopenedOrOpenedCount).toBe(1);
    expect(summary.closedCount).toBe(1);
    expect(sourceLogsCreated).toHaveLength(1);
    const transitioned = concursos.find((c) => c.id === 'existing-upcoming');
    expect(transitioned?.status).toBe('OPEN');
    expect(transitioned?.notificationAt).toEqual(new Date('2026-12-14T12:00:00Z'));
    expect(transitioned?.notificationSeenAt).toBeNull();
    const created = concursos.find((c) => c.fingerprint === 'sc:prefeitura-tubarao');
    expect(created?.notificationAt).toEqual(new Date('2026-12-14T12:00:00Z'));
    expect(created?.notificationSeenAt).toBeNull();
    expect(concursos.find((c) => c.id === 'existing-expired')?.status).toBe('CLOSED');
  });

  it('marks run as PARTIAL with explicit limitations when one source fails', async () => {
    const { db } = makeFakeDb();
    const scrapeSourcesImpl = vi.fn<() => Promise<SourceScrapeResult[]>>().mockResolvedValue([
      {
        sourceKey: 'pci_sc',
        sourceName: 'PCI Concursos — Santa Catarina',
        sourceUrl: 'https://www.pciconcursos.com.br/concursos/sul/',
        status: 'OK',
        httpStatus: 200,
        itemsScraped: 5,
        candidatesMatched: 0,
        detailPagesFetched: 0,
        detailPagesFailed: 0,
        durationMs: 100,
        warningMessage: null,
        errorMessage: null,
        items: [],
      },
      {
        sourceKey: 'cnb_sc',
        sourceName: 'Concursos no Brasil — Santa Catarina',
        sourceUrl: 'https://concursosnobrasil.com/concursos/sc/',
        status: 'ERROR',
        httpStatus: 503,
        itemsScraped: 0,
        candidatesMatched: 0,
        detailPagesFetched: 0,
        detailPagesFailed: 0,
        durationMs: 250,
        warningMessage: null,
        errorMessage: 'HTTP 503 while fetching Concursos no Brasil — Santa Catarina',
        items: [],
      },
    ]);

    const summary = await runConcursoSearch(db, {
      trigger: 'MANUAL_UI',
      notifyTelegram: false,
      scrapeSourcesImpl,
      verifyCandidatesImpl: vi.fn().mockResolvedValue({
        provider: 'gemini',
        modelUsed: 'gemini-3.5-flash-lite',
        aiStatus: 'OK',
        aiErrorMessage: null,
        limitations: [],
        decisions: new Map(),
      }),
    });

    expect(summary.status).toBe('PARTIAL');
    expect(summary.sourcesCheckedCount).toBe(2);
    expect(summary.sourcesSucceededCount).toBe(1);
    expect(summary.limitations[0]).toContain('HTTP 503');
  });

  it('notifies Telegram for both unnotified OPEN and UPCOMING concursos discovered previously and stamps notification timestamps', async () => {
    const unnotifiedOpen: StoredConcurso = {
      id: 'existing-unnotified-open',
      fingerprint: 'sc:ciasc',
      title: 'CIASC - SC — Analista de TI',
      organization: 'CIASC',
      status: 'OPEN',
      locationScope: 'SANTA_CATARINA',
      city: 'Florianópolis',
      state: 'SC',
      workMode: 'HYBRID',
      salaryText: 'R$ 10.000,00',
      registrationEnd: new Date('2027-01-20T00:00:00.000Z'),
      sourceUrl: 'https://www.pciconcursos.com.br/noticias/ciasc',
      aiSummary: 'Aberto em SC.',
      aiConfidence: 'HIGH',
      missedFullRunsCount: 0,
      closedAt: null,
      notifiedOpenAt: null,
      notifiedUpcomingAt: null,
      isDismissed: false,
    };
    const unnotifiedUpcoming: StoredConcurso = {
      id: 'existing-unnotified-upcoming',
      fingerprint: 'br:serpro',
      title: 'SERPRO — Analista de TI',
      organization: 'SERPRO',
      status: 'UPCOMING',
      locationScope: 'NACIONAL',
      city: null,
      state: 'BR',
      workMode: 'REMOTE',
      salaryText: null,
      registrationEnd: null,
      sourceUrl: 'https://concursosnobrasil.com/concursos/br/serpro/',
      aiSummary: 'Previsto com teletrabalho.',
      aiConfidence: 'HIGH',
      missedFullRunsCount: 0,
      closedAt: null,
      notifiedOpenAt: null,
      notifiedUpcomingAt: null,
      isDismissed: false,
    };
    const dismissedUpcoming: StoredConcurso = {
      ...unnotifiedUpcoming,
      id: 'dismissed-upcoming',
      fingerprint: 'sc:tce-sc',
      title: 'TCE-SC',
      organization: 'TCE-SC',
      locationScope: 'SANTA_CATARINA',
      state: 'SC',
      sourceUrl: 'https://www.pciconcursos.com.br/noticias/tce-sc',
      isDismissed: true,
    };

    const { db, concursos } = makeFakeDb([unnotifiedOpen, unnotifiedUpcoming, dismissedUpcoming]);

    const scrapeSourcesImpl = vi.fn<() => Promise<SourceScrapeResult[]>>().mockResolvedValue([
      {
        sourceKey: 'pci_sc',
        sourceName: 'PCI Concursos — Santa Catarina',
        sourceUrl: 'https://www.pciconcursos.com.br/concursos/sul/',
        status: 'OK',
        httpStatus: 200,
        itemsScraped: 3,
        candidatesMatched: 0,
        detailPagesFetched: 0,
        detailPagesFailed: 0,
        durationMs: 100,
        warningMessage: null,
        errorMessage: null,
        items: [
          {
            sourceKey: 'pci_sc',
            sourceName: 'PCI Concursos — Santa Catarina',
            sourceUrl: 'https://www.pciconcursos.com.br/concursos/sul/',
            title: 'CIASC - SC — Analista de TI',
            organization: 'CIASC',
            detailUrl: 'https://www.pciconcursos.com.br/noticias/ciasc',
            state: 'SC',
            city: 'Florianópolis',
            statusHint: 'OPEN',
            snippet: 'Analista de TI - R$ 10.000,00',
            salaryText: 'R$ 10.000,00',
            vacanciesText: '4 vagas',
            registrationEndHint: '2027-01-20',
            bancaHint: 'FEPESE',
          },
          {
            sourceKey: 'cnb_nacional',
            sourceName: 'Concursos no Brasil — Nacional',
            sourceUrl: 'https://concursosnobrasil.com/concursos/br/',
            title: 'SERPRO — Analista de TI',
            organization: 'SERPRO',
            detailUrl: 'https://concursosnobrasil.com/concursos/br/serpro/',
            state: 'BR',
            city: null,
            statusHint: 'UPCOMING',
            snippet: 'Previsto para Tecnologia da Informação remoto',
            salaryText: null,
            vacanciesText: null,
            registrationEndHint: null,
            bancaHint: null,
          },
          {
            sourceKey: 'pci_sc',
            sourceName: 'PCI Concursos — Santa Catarina',
            sourceUrl: 'https://www.pciconcursos.com.br/concursos/sul/',
            title: 'TCE-SC',
            organization: 'TCE-SC',
            detailUrl: 'https://www.pciconcursos.com.br/noticias/tce-sc',
            state: 'SC',
            city: 'Florianópolis',
            statusHint: 'UPCOMING',
            snippet: 'Previsto para Auditor de TI',
            salaryText: null,
            vacanciesText: null,
            registrationEndHint: null,
            bancaHint: null,
          },
        ],
      },
    ]);

    const telegramBodies: string[] = [];
    const telegramFetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body)) as { text: string };
      telegramBodies.push(payload.text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const summary = await runConcursoSearch(db, {
      trigger: 'SCHEDULED',
      notifyTelegram: true,
      now: new Date('2026-12-14T12:00:00Z'),
      fetchImpl: vi.fn().mockImplementation(async () => new Response('<article>Edital TI</article>', { status: 200 })),
      dnsLookup: vi.fn().mockResolvedValue([{ address: '104.21.10.20', family: 4 }]),
      scrapeSourcesImpl,
      verifyCandidatesImpl: vi.fn().mockResolvedValue({
        provider: 'gemini',
        modelUsed: 'gemini-3.5-flash-lite',
        aiStatus: 'OK',
        aiErrorMessage: null,
        limitations: [],
        decisions: new Map([
          [
            'br:serpro',
            {
              fingerprint: 'br:serpro',
              matches: true,
              confidence: 'HIGH',
              status: 'UPCOMING',
              locationScope: 'NACIONAL',
              city: null,
              state: 'BR',
              workMode: 'REMOTE',
              roles: ['Analista de TI'],
              banca: null,
              educationRequirement: 'Superior em TI',
              acceptsSistemasInformacao: true,
              salaryText: null,
              vacanciesText: null,
              registrationStart: null,
              registrationEnd: null,
              editalUrl: null,
              summary: 'Previsto com teletrabalho.',
            },
          ],
          [
            'sc:tce-sc',
            {
              fingerprint: 'sc:tce-sc',
              matches: true,
              confidence: 'HIGH',
              status: 'UPCOMING',
              locationScope: 'SANTA_CATARINA',
              city: 'Florianópolis',
              state: 'SC',
              workMode: 'IN_PERSON',
              roles: ['Auditor de TI'],
              banca: null,
              educationRequirement: 'Superior em TI',
              acceptsSistemasInformacao: true,
              salaryText: null,
              vacanciesText: null,
              registrationStart: null,
              registrationEnd: null,
              editalUrl: null,
              summary: 'Previsto em SC.',
            },
          ],
        ]),
      }),
      notificationOptions: {
        botToken: 'tok',
        chatId: '123',
        fetchImpl: telegramFetch,
      },
    });

    expect(summary.telegramNotified).toBe(true);
    expect(telegramBodies).toHaveLength(1);
    expect(telegramBodies[0]).toContain('CIASC - SC — Analista de TI');
    expect(telegramBodies[0]).toContain('SERPRO — Analista de TI');
    expect(telegramBodies[0]).not.toContain('TCE-SC');
    expect(concursos.find((c) => c.id === 'existing-unnotified-open')?.notifiedOpenAt).not.toBeNull();
    expect(concursos.find((c) => c.id === 'existing-unnotified-upcoming')?.notifiedUpcomingAt).not.toBeNull();
    expect(concursos.find((c) => c.id === 'dismissed-upcoming')?.notifiedUpcomingAt).toBeNull();
  });

  it('consolidates pre-existing duplicate DB concursos atomically without re-notifying Telegram and preserves user fields', async () => {
    const scgasOlder: StoredConcurso = {
      id: 'scgas-dec13',
      fingerprint: 'sc:scgas-sc',
      canonicalKey: null,
      sourceFingerprints: ['sc:scgas-sc'],
      title: 'SCGÁS - SC abre concurso público com salários de até R$ 10,2 mil em Florianópolis',
      organization: 'SCGÁS - Companhia de Gás de Santa Catarina - SC',
      banca: 'IESES',
      status: 'OPEN',
      locationScope: 'SANTA_CATARINA',
      city: 'Florianópolis',
      state: 'SC',
      workMode: 'IN_PERSON',
      roles: ['Analista de Sistemas e Software'],
      salaryText: 'R$ 4.188,65 a R$ 10.256,51',
      registrationEnd: new Date('2027-01-15T00:00:00.000Z'),
      sourceName: 'PCI Concursos — Santa Catarina',
      sourceUrl: 'https://www.pciconcursos.com.br/noticias/scgas-sc-abre-concurso',
      sources: [
        {
          sourceName: 'PCI Concursos — Santa Catarina',
          sourceUrl: 'https://www.pciconcursos.com.br/noticias/scgas-sc-abre-concurso',
          firstSeenAt: '2026-12-13T12:00:00.000Z',
        },
      ],
      aiSummary: 'O concurso da SCGÁS oferece vaga em Florianópolis.',
      aiConfidence: 'HIGH',
      firstSeenAt: new Date('2026-12-13T12:00:00.000Z'),
      lastSeenAt: new Date('2026-12-13T12:00:00.000Z'),
      missedFullRunsCount: 0,
      closedAt: null,
      notifiedOpenAt: new Date('2026-12-13T12:05:00.000Z'),
      notifiedUpcomingAt: null,
      notificationAt: new Date('2026-12-13T12:00:00.000Z'),
      notificationSeenAt: new Date('2026-12-14T10:00:00.000Z'),
      isFavorite: true,
      isDismissed: false,
      notes: 'Estudar IESES',
    };
    const scgasDuplicate: StoredConcurso = {
      ...scgasOlder,
      id: 'scgas-dec20',
      fingerprint: 'sc:scgas-companhia-gas-santa-catarina-sc',
      sourceFingerprints: ['sc:scgas-companhia-gas-santa-catarina-sc'],
      sourceName: 'PCI Concursos — Analista de TI',
      sources: [
        {
          sourceName: 'PCI Concursos — Analista de TI',
          sourceUrl: 'https://www.pciconcursos.com.br/noticias/scgas-sc-abre-concurso',
          firstSeenAt: '2026-12-20T12:00:00.000Z',
        },
      ],
      firstSeenAt: new Date('2026-12-20T12:00:00.000Z'),
      lastSeenAt: new Date('2026-12-20T12:00:00.000Z'),
      notifiedOpenAt: null,
      notificationAt: new Date('2026-12-20T12:00:00.000Z'),
      notificationSeenAt: new Date('2026-12-20T15:00:00.000Z'),
      isFavorite: false,
      notes: null,
    };

    const { db, concursos } = makeFakeDb([scgasOlder, scgasDuplicate]);
    const telegramFetch = vi.fn();

    const summary = await runConcursoSearch(db, {
      trigger: 'SCHEDULED',
      notifyTelegram: true,
      now: new Date('2026-12-30T12:00:00Z'),
      scrapeSourcesImpl: vi.fn().mockResolvedValue([
        {
          sourceKey: 'pci_sc',
          sourceName: 'PCI Concursos — Santa Catarina',
          sourceUrl: 'https://www.pciconcursos.com.br/concursos/sul/',
          status: 'OK',
          httpStatus: 200,
          itemsScraped: 1,
          candidatesMatched: 0,
          detailPagesFetched: 0,
          detailPagesFailed: 0,
          durationMs: 50,
          warningMessage: null,
          errorMessage: null,
          items: [
            {
              sourceKey: 'pci_sc',
              sourceName: 'PCI Concursos — Santa Catarina',
              sourceUrl: 'https://www.pciconcursos.com.br/concursos/sul/',
              title: 'SCGÁS - SC abre concurso público com salários de até R$ 10,2 mil em Florianópolis',
              organization: 'SCGÁS - Companhia de Gás de Santa Catarina - SC',
              detailUrl: 'https://www.pciconcursos.com.br/noticias/scgas-sc-abre-concurso',
              state: 'SC',
              city: 'Florianópolis',
              statusHint: 'OPEN',
              snippet: 'Analista de Sistemas e Software',
              salaryText: 'R$ 10.256,51',
              vacanciesText: '1 vaga',
              registrationEndHint: '2027-01-15',
              bancaHint: 'IESES',
            },
          ],
        },
      ]),
      verifyCandidatesImpl: vi.fn().mockResolvedValue({
        provider: 'gemini',
        modelUsed: 'gemini-3.5-flash-lite',
        aiStatus: 'OK',
        aiErrorMessage: null,
        limitations: [],
        decisions: new Map(),
      }),
      notificationOptions: { botToken: 'tok', chatId: '123', fetchImpl: telegramFetch },
    });

    expect(summary.status).toBe('SUCCESS');
    expect(summary.candidatesEvaluatedCount).toBe(0);
    expect(summary.telegramNotified).toBe(false);
    expect(telegramFetch).not.toHaveBeenCalled();
    expect(concursos).toHaveLength(1);
    expect(concursos[0]?.id).toBe('scgas-dec13');
    expect(concursos[0]?.isFavorite).toBe(true);
    expect(concursos[0]?.notes).toBe('Estudar IESES');
    expect(concursos[0]?.firstSeenAt?.toISOString()).toBe('2026-12-13T12:00:00.000Z');
    expect(concursos[0]?.sourceFingerprints).toEqual([
      'sc:scgas-sc',
      'sc:scgas-companhia-gas-santa-catarina-sc',
    ]);
    expect(concursos[0]?.sourceName).toBe(
      'PCI Concursos — Santa Catarina + PCI Concursos — Analista de TI',
    );
  });

  it('groups two newly verified cross-portal candidates sharing a Gemini canonicalKey into a single created row', async () => {
    const { db, concursos } = makeFakeDb();

    const summary = await runConcursoSearch(db, {
      trigger: 'MANUAL_UI',
      notifyTelegram: false,
      now: new Date('2026-12-30T12:00:00Z'),
      fetchImpl: vi.fn().mockImplementation(async () => new Response('<article>Edital TI</article>', { status: 200 })),
      dnsLookup: vi.fn().mockResolvedValue([{ address: '104.21.10.20', family: 4 }]),
      scrapeSourcesImpl: vi.fn().mockResolvedValue([
        {
          sourceKey: 'pci_sc',
          sourceName: 'PCI Concursos — Santa Catarina',
          sourceUrl: 'https://www.pciconcursos.com.br/concursos/sul/',
          status: 'OK',
          httpStatus: 200,
          itemsScraped: 1,
          candidatesMatched: 0,
          detailPagesFetched: 0,
          detailPagesFailed: 0,
          durationMs: 50,
          warningMessage: null,
          errorMessage: null,
          items: [
            {
              sourceKey: 'pci_sc',
              sourceName: 'PCI Concursos — Santa Catarina',
              sourceUrl: 'https://www.pciconcursos.com.br/concursos/sul/',
              title: 'Companhia de Gás de Santa Catarina abre concurso',
              organization: 'Companhia de Gás de Santa Catarina',
              detailUrl: 'https://www.pciconcursos.com.br/noticias/companhia-gas-sc',
              state: 'SC',
              city: 'Florianópolis',
              statusHint: 'OPEN',
              snippet: 'Analista de Sistemas — R$ 10.256,51',
              salaryText: 'R$ 10.256,51',
              vacanciesText: '1 vaga',
              registrationEndHint: '2027-01-15',
              bancaHint: 'IESES',
            },
          ],
        },
        {
          sourceKey: 'cnb_sc',
          sourceName: 'Concursos no Brasil — Santa Catarina',
          sourceUrl: 'https://concursosnobrasil.com/concursos/sc/',
          status: 'OK',
          httpStatus: 200,
          itemsScraped: 1,
          candidatesMatched: 0,
          detailPagesFetched: 0,
          detailPagesFailed: 0,
          durationMs: 60,
          warningMessage: null,
          errorMessage: null,
          items: [
            {
              sourceKey: 'cnb_sc',
              sourceName: 'Concursos no Brasil — Santa Catarina',
              sourceUrl: 'https://concursosnobrasil.com/concursos/sc/',
              title: 'SCGÁS',
              organization: 'SCGÁS',
              detailUrl: 'https://concursosnobrasil.com/concursos/sc/scgas/',
              state: 'SC',
              city: null,
              statusHint: 'OPEN',
              snippet: 'Analista de TI — nível superior',
              salaryText: null,
              vacanciesText: null,
              registrationEndHint: null,
              bancaHint: null,
            },
          ],
        },
      ]),
      verifyCandidatesImpl: vi.fn().mockResolvedValue({
        provider: 'gemini',
        modelUsed: 'gemini-3.5-flash-lite',
        aiStatus: 'OK',
        aiErrorMessage: null,
        limitations: [],
        decisions: new Map([
          [
            'sc:companhia-gas-santa-catarina',
            {
              fingerprint: 'sc:companhia-gas-santa-catarina',
              canonicalKey: 'sc:scgas',
              mergeIntoConcursoId: null,
              matches: true,
              confidence: 'HIGH',
              status: 'OPEN',
              locationScope: 'SANTA_CATARINA',
              city: 'Florianópolis',
              state: 'SC',
              workMode: 'IN_PERSON',
              roles: ['Analista de Sistemas'],
              banca: 'IESES',
              educationRequirement: 'Superior em TI',
              acceptsSistemasInformacao: true,
              salaryText: 'R$ 10.256,51',
              vacanciesText: '1 vaga',
              registrationStart: null,
              registrationEnd: '2027-01-15',
              editalUrl: null,
              summary: 'Concurso SCGÁS em Florianópolis.',
            },
          ],
          [
            'sc:scgas',
            {
              fingerprint: 'sc:scgas',
              canonicalKey: 'sc:scgas',
              mergeIntoConcursoId: null,
              matches: true,
              confidence: 'MEDIUM',
              status: 'OPEN',
              locationScope: 'SANTA_CATARINA',
              city: 'Florianópolis',
              state: 'SC',
              workMode: 'IN_PERSON',
              roles: ['Analista de TI'],
              banca: null,
              educationRequirement: 'Superior em TI',
              acceptsSistemasInformacao: true,
              salaryText: null,
              vacanciesText: null,
              registrationStart: null,
              registrationEnd: '2027-01-15',
              editalUrl: null,
              summary: 'Concurso SCGÁS.',
            },
          ],
        ]),
      }),
    });

    expect(summary.status).toBe('SUCCESS');
    expect(summary.newFoundCount).toBe(1);
    expect(concursos).toHaveLength(1);
    expect(concursos[0]?.canonicalKey).toBe('sc:scgas');
    expect(concursos[0]?.sourceFingerprints).toEqual(['sc:companhia-gas-santa-catarina', 'sc:scgas']);
    expect(concursos[0]?.roles).toEqual(['Analista de Sistemas', 'Analista de TI']);
    expect(Array.isArray(concursos[0]?.sources)).toBe(true);
    expect((concursos[0]?.sources as unknown[]).length).toBe(2);
  });

  it('does not downgrade an already-OPEN notified exam or re-spam Telegram when a slower portal lists a stale UPCOMING alias', async () => {
    const existingOpen: StoredConcurso = {
      id: 'existing-scgas',
      fingerprint: 'sc:scgas-companhia-gas-santa-catarina-sc',
      canonicalKey: 'sc:scgas',
      sourceFingerprints: ['sc:scgas-companhia-gas-santa-catarina-sc'],
      title: 'SCGÁS - SC abre concurso público',
      organization: 'SCGÁS - Companhia de Gás de Santa Catarina - SC',
      banca: 'IESES',
      status: 'OPEN',
      locationScope: 'SANTA_CATARINA',
      city: 'Florianópolis',
      state: 'SC',
      workMode: 'IN_PERSON',
      roles: ['Analista de Sistemas'],
      salaryText: 'R$ 10.256,51',
      registrationEnd: new Date('2027-01-15T00:00:00.000Z'),
      sourceName: 'PCI Concursos — Santa Catarina',
      sourceUrl: 'https://www.pciconcursos.com.br/noticias/scgas',
      sources: [
        {
          sourceName: 'PCI Concursos — Santa Catarina',
          sourceUrl: 'https://www.pciconcursos.com.br/noticias/scgas',
        },
      ],
      aiSummary: 'Concurso aberto da SCGÁS.',
      aiConfidence: 'HIGH',
      firstSeenAt: new Date('2026-12-13T12:00:00.000Z'),
      lastSeenAt: new Date('2026-12-13T12:00:00.000Z'),
      missedFullRunsCount: 0,
      closedAt: null,
      notifiedOpenAt: new Date('2026-12-13T12:05:00.000Z'),
      notifiedUpcomingAt: null,
      notificationAt: new Date('2026-12-13T12:00:00.000Z'),
      notificationSeenAt: new Date('2026-12-14T10:00:00.000Z'),
      isDismissed: false,
    };

    const { db, concursos } = makeFakeDb([existingOpen]);
    const telegramFetch = vi.fn();

    const summary = await runConcursoSearch(db, {
      trigger: 'SCHEDULED',
      notifyTelegram: true,
      now: new Date('2026-12-30T12:00:00Z'),
      fetchImpl: vi.fn().mockImplementation(async () => new Response('<article>Previsto TI</article>', { status: 200 })),
      dnsLookup: vi.fn().mockResolvedValue([{ address: '104.21.10.20', family: 4 }]),
      scrapeSourcesImpl: vi.fn().mockResolvedValue([
        {
          sourceKey: 'cnb_sc',
          sourceName: 'Concursos no Brasil — Santa Catarina',
          sourceUrl: 'https://concursosnobrasil.com/concursos/sc/',
          status: 'OK',
          httpStatus: 200,
          itemsScraped: 1,
          candidatesMatched: 0,
          detailPagesFetched: 0,
          detailPagesFailed: 0,
          durationMs: 40,
          warningMessage: null,
          errorMessage: null,
          items: [
            {
              sourceKey: 'cnb_sc',
              sourceName: 'Concursos no Brasil — Santa Catarina',
              sourceUrl: 'https://concursosnobrasil.com/concursos/sc/',
              title: 'Companhia de Gás de Santa Catarina previsto',
              organization: 'Companhia de Gás de Santa Catarina',
              detailUrl: 'https://concursosnobrasil.com/concursos/sc/companhia-gas/',
              state: 'SC',
              city: 'Florianópolis',
              statusHint: 'UPCOMING',
              snippet: 'Previsto para Analista de TI',
              salaryText: null,
              vacanciesText: null,
              registrationEndHint: null,
              bancaHint: null,
            },
          ],
        },
      ]),
      verifyCandidatesImpl: vi.fn().mockResolvedValue({
        provider: 'gemini',
        modelUsed: 'gemini-3.5-flash-lite',
        aiStatus: 'OK',
        aiErrorMessage: null,
        limitations: [],
        decisions: new Map([
          [
            'sc:companhia-gas-santa-catarina',
            {
              fingerprint: 'sc:companhia-gas-santa-catarina',
              canonicalKey: 'sc:scgas',
              mergeIntoConcursoId: 'existing-scgas',
              matches: true,
              confidence: 'MEDIUM',
              status: 'UPCOMING',
              locationScope: 'SANTA_CATARINA',
              city: 'Florianópolis',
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
          ],
        ]),
      }),
      notificationOptions: { botToken: 'tok', chatId: '123', fetchImpl: telegramFetch },
    });

    expect(summary.status).toBe('SUCCESS');
    expect(summary.telegramNotified).toBe(false);
    expect(telegramFetch).not.toHaveBeenCalled();
    expect(concursos).toHaveLength(1);
    expect(concursos[0]?.status).toBe('OPEN');
    expect(concursos[0]?.notificationSeenAt?.toISOString()).toBe('2026-12-14T10:00:00.000Z');
    expect(concursos[0]?.sourceFingerprints).toContain('sc:companhia-gas-santa-catarina');
  });

  it('keeps an OPEN exam alive during closure detection when seen only via an absorbed sourceFingerprint', async () => {
    const existingOpen: StoredConcurso = {
      id: 'open-with-alias',
      fingerprint: 'sc:legacy-primary-fp',
      canonicalKey: 'sc:ciasc',
      sourceFingerprints: ['sc:legacy-primary-fp', 'sc:ciasc'],
      title: 'CIASC - SC',
      organization: 'CIASC',
      status: 'OPEN',
      locationScope: 'SANTA_CATARINA',
      city: 'Florianópolis',
      state: 'SC',
      workMode: 'HYBRID',
      salaryText: 'R$ 10.000,00',
      registrationEnd: null,
      sourceName: 'PCI Concursos — Santa Catarina',
      sourceUrl: 'https://www.pciconcursos.com.br/noticias/ciasc-old',
      sources: [
        {
          sourceName: 'PCI Concursos — Santa Catarina',
          sourceUrl: 'https://www.pciconcursos.com.br/noticias/ciasc-old',
        },
      ],
      aiSummary: 'Aberto.',
      aiConfidence: 'HIGH',
      missedFullRunsCount: 1,
      closedAt: null,
      notifiedOpenAt: new Date('2026-12-13T12:05:00.000Z'),
      notifiedUpcomingAt: null,
      isDismissed: false,
    };

    const { db, concursos } = makeFakeDb([existingOpen]);

    const summary = await runConcursoSearch(db, {
      trigger: 'SCHEDULED',
      notifyTelegram: false,
      now: new Date('2026-12-30T12:00:00Z'),
      scrapeSourcesImpl: vi.fn().mockResolvedValue([
        {
          sourceKey: 'cnb_sc',
          sourceName: 'Concursos no Brasil — Santa Catarina',
          sourceUrl: 'https://concursosnobrasil.com/concursos/sc/',
          status: 'OK',
          httpStatus: 200,
          itemsScraped: 1,
          candidatesMatched: 0,
          detailPagesFetched: 0,
          detailPagesFailed: 0,
          durationMs: 40,
          warningMessage: null,
          errorMessage: null,
          items: [
            {
              sourceKey: 'cnb_sc',
              sourceName: 'Concursos no Brasil — Santa Catarina',
              sourceUrl: 'https://concursosnobrasil.com/concursos/sc/',
              title: 'CIASC',
              organization: 'CIASC',
              detailUrl: 'https://concursosnobrasil.com/concursos/sc/ciasc/',
              state: 'SC',
              city: 'Florianópolis',
              statusHint: 'OPEN',
              snippet: 'Analista de TI — Nível Superior',
              salaryText: null,
              vacanciesText: null,
              registrationEndHint: null,
              bancaHint: null,
            },
          ],
        },
      ]),
      verifyCandidatesImpl: vi.fn().mockResolvedValue({
        provider: 'gemini',
        modelUsed: 'gemini-3.5-flash-lite',
        aiStatus: 'OK',
        aiErrorMessage: null,
        limitations: [],
        decisions: new Map(),
      }),
    });

    expect(summary.status).toBe('SUCCESS');
    expect(summary.closedCount).toBe(0);
    expect(concursos[0]?.status).toBe('OPEN');
    expect(concursos[0]?.missedFullRunsCount).toBe(0);
  });
});
