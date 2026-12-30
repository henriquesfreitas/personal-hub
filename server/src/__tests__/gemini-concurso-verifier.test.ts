import { describe, expect, it, vi } from 'vitest';
import {
  consolidateLegacyConcursosWithGemini,
  DEFAULT_GEMINI_FALLBACK_MODEL,
  DEFAULT_GEMINI_PRIMARY_MODEL,
  evaluateCandidateWithKeywords,
  parseGeminiRateLimitError,
  verifyCandidatesWithGemini,
} from '../services/concursos/gemini-concurso-verifier.js';
import type { ConcursoCandidate } from '../services/concursos/types.js';

function makeCandidate(index: number): ConcursoCandidate {
  return {
    fingerprint: `sc:org-${String(index)}`,
    sourceFingerprints: [`sc:org-${String(index)}`],
    primarySourceKey: 'pci_sc',
    sourceKeys: ['pci_sc'],
    sourceName: 'PCI Concursos — Santa Catarina',
    sourceUrl: `https://www.pciconcursos.com.br/noticias/org-${String(index)}`,
    sources: [
      {
        sourceName: 'PCI Concursos — Santa Catarina',
        sourceUrl: `https://www.pciconcursos.com.br/noticias/org-${String(index)}`,
      },
    ],
    title: `Órgão ${String(index)} - SC — Analista de TI`,
    organization: `Órgão ${String(index)}`,
    state: 'SC',
    city: 'Tubarão',
    statusHint: 'OPEN',
    snippet: 'Analista de Tecnologia da Informação — Nível Superior em Sistemas de Informação',
    salaryText: 'R$ 9.500,00',
    vacanciesText: '2 vagas',
    registrationEndHint: '2027-02-15',
    bancaHint: 'FEPESE',
    detailText: 'Aceita graduação em Sistemas de Informação. Lotação em Tubarão/SC.',
    editalUrl: null,
  };
}

function geminiOkResponse(decisions: unknown[]): Response {
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ text: JSON.stringify({ decisions }) }],
          },
        },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function decisionPayload(fingerprint: string) {
  return {
    fingerprint,
    matches: true,
    confidence: 'HIGH',
    status: 'OPEN',
    locationScope: 'SANTA_CATARINA',
    city: 'Tubarão',
    state: 'SC',
    workMode: 'IN_PERSON',
    roles: ['Analista de TI'],
    banca: 'FEPESE',
    educationRequirement: 'Superior em Sistemas de Informação ou áreas afins',
    acceptsSistemasInformacao: true,
    salaryText: 'R$ 9.500,00',
    vacanciesText: '2 vagas',
    registrationStart: '2027-01-10',
    registrationEnd: '2027-02-15',
    editalUrl: null,
    summary: 'Aceita Sistemas de Informação e tem lotação em Tubarão/SC.',
  };
}

describe('parseGeminiRateLimitError', () => {
  it('detects PerMinute limits and extracts RetryInfo delay with safety buffer', () => {
    const body = JSON.stringify({
      error: {
        code: 429,
        message: 'Rate limit exceeded',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }],
          },
          {
            '@type': 'type.googleapis.com/google.rpc.RetryInfo',
            retryDelay: '18s',
          },
        ],
      },
    });

    const parsed = parseGeminiRateLimitError(body);
    expect(parsed.kind).toBe('PER_MINUTE');
    expect(parsed.retryDelayMs).toBe(20_000);
  });

  it('detects PerDay limits strictly as DAILY', () => {
    const body = JSON.stringify({
      error: {
        code: 429,
        message: 'Daily quota exhausted',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }],
          },
        ],
      },
    });

    const parsed = parseGeminiRateLimitError(body);
    expect(parsed.kind).toBe('DAILY');
  });
});

describe('verifyCandidatesWithGemini', () => {
  it('uses gemini-3.5-flash-lite by default, sends x-goog-api-key header (never in URL), and paces batches', async () => {
    const sleepImpl = vi.fn().mockResolvedValue(undefined);
    const fetchImpl = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      expect(url).toContain(DEFAULT_GEMINI_PRIMARY_MODEL);
      expect(url).not.toContain('secret-key-123');
      expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('secret-key-123');

      const body = JSON.parse(String(init?.body)) as { contents: Array<{ parts: Array<{ text: string }> }> };
      const text = body.contents[0]!.parts[0]!.text;
      const fp = text.includes('sc:org-1') ? 'sc:org-1' : 'sc:org-2';
      return geminiOkResponse([decisionPayload(fp)]);
    });

    const result = await verifyCandidatesWithGemini([makeCandidate(1), makeCandidate(2)], {
      apiKey: 'secret-key-123',
      batchSize: 1,
      interBatchDelayMs: 4_000,
      fetchImpl,
      sleepImpl,
    });

    expect(result.aiStatus).toBe('OK');
    expect(result.modelUsed).toBe(DEFAULT_GEMINI_PRIMARY_MODEL);
    expect(result.decisions.size).toBe(2);
    expect(sleepImpl).toHaveBeenCalledTimes(1);
    expect(sleepImpl).toHaveBeenCalledWith(4_000);
  });

  it('delays and retries on gemini-3.5-flash-lite for PerMinute 429 without switching to 3.1', async () => {
    const sleepImpl = vi.fn().mockResolvedValue(undefined);
    const urlsCalled: string[] = [];

    const fetchImpl = vi.fn().mockImplementation(async (url: string) => {
      urlsCalled.push(url);
      if (urlsCalled.length === 1) {
        return new Response(
          JSON.stringify({
            error: {
              code: 429,
              details: [
                {
                  '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
                  violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }],
                },
                {
                  '@type': 'type.googleapis.com/google.rpc.RetryInfo',
                  retryDelay: '12s',
                },
              ],
            },
          }),
          { status: 429 },
        );
      }
      return geminiOkResponse([decisionPayload('sc:org-1')]);
    });

    const result = await verifyCandidatesWithGemini([makeCandidate(1)], {
      apiKey: 'test-key',
      interBatchDelayMs: 0,
      fetchImpl,
      sleepImpl,
    });

    expect(result.aiStatus).toBe('OK');
    expect(result.modelUsed).toBe(DEFAULT_GEMINI_PRIMARY_MODEL);
    expect(urlsCalled).toHaveLength(2);
    expect(urlsCalled.every((u) => u.includes(DEFAULT_GEMINI_PRIMARY_MODEL))).toBe(true);
    expect(urlsCalled.some((u) => u.includes(DEFAULT_GEMINI_FALLBACK_MODEL))).toBe(false);
    expect(sleepImpl).toHaveBeenCalledWith(14_000);
  });

  it('switches to gemini-3.1-flash-lite strictly when PerDay quota is reached on 3.5', async () => {
    const sleepImpl = vi.fn().mockResolvedValue(undefined);
    const urlsCalled: string[] = [];

    const fetchImpl = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      urlsCalled.push(url);
      if (urlsCalled.length === 1) {
        return new Response(
          JSON.stringify({
            error: {
              code: 429,
              details: [
                {
                  '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
                  violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }],
                },
              ],
            },
          }),
          { status: 429 },
        );
      }
      const body = JSON.parse(String(init?.body)) as { contents: Array<{ parts: Array<{ text: string }> }> };
      const text = body.contents[0]!.parts[0]!.text;
      const fp = text.includes('sc:org-1') ? 'sc:org-1' : 'sc:org-2';
      return geminiOkResponse([decisionPayload(fp)]);
    });

    const result = await verifyCandidatesWithGemini([makeCandidate(1), makeCandidate(2)], {
      apiKey: 'test-key',
      batchSize: 1,
      interBatchDelayMs: 0,
      fetchImpl,
      sleepImpl,
    });

    expect(result.aiStatus).toBe('OK');
    expect(result.modelUsed).toBe(`${DEFAULT_GEMINI_PRIMARY_MODEL} -> ${DEFAULT_GEMINI_FALLBACK_MODEL}`);
    expect(result.limitations[0]).toContain('Daily quota reached');
    expect(urlsCalled[0]).toContain(DEFAULT_GEMINI_PRIMARY_MODEL);
    expect(urlsCalled[1]).toContain(DEFAULT_GEMINI_FALLBACK_MODEL);
    expect(urlsCalled[2]).toContain(DEFAULT_GEMINI_FALLBACK_MODEL);
  });

  it('falls back to keyword classification with SKIPPED status when GEMINI_API_KEY is unset', async () => {
    const result = await verifyCandidatesWithGemini([makeCandidate(1)], {
      apiKey: '',
    });

    expect(result.aiStatus).toBe('SKIPPED');
    expect(result.limitations[0]).toContain('GEMINI_API_KEY is not configured');
    expect(result.decisions.get('sc:org-1')?.confidence).toBe('KEYWORD_ONLY');
    expect(result.decisions.get('sc:org-1')?.matches).toBe(true);
  });

  it('forces matches=false when Gemini flags isTemporary=true and instructs Gemini via systemInstruction on temporário and national SC/home-office rules for OPEN and UPCOMING', async () => {
    let capturedSystemInstruction = '';
    let capturedUserContent = '';
    const fetchImpl = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        systemInstruction?: { parts: Array<{ text: string }> };
        contents: Array<{ parts: Array<{ text: string }> }>;
      };
      capturedSystemInstruction = body.systemInstruction?.parts[0]?.text ?? '';
      capturedUserContent = body.contents[0]!.parts[0]!.text;
      return geminiOkResponse([
        {
          ...decisionPayload('sc:org-1'),
          matches: true,
          isTemporary: true,
        },
      ]);
    });

    const result = await verifyCandidatesWithGemini([makeCandidate(1)], {
      apiKey: 'test-key',
      interBatchDelayMs: 0,
      fetchImpl,
    });

    expect(capturedSystemInstruction).toContain('Sem temporários');
    expect(capturedSystemInstruction).toContain('OPEN e UPCOMING');
    expect(capturedSystemInstruction).toContain('historicamente oferecer');
    expect(capturedSystemInstruction).toContain('home office');
    expect(capturedUserContent).not.toContain('Sem temporários');
    expect(result.decisions.get('sc:org-1')?.matches).toBe(false);
  });

  it('rejects temporary and non-SC/non-remote national candidates in keyword fallback for both OPEN and UPCOMING', () => {
    const tempUpcoming: ConcursoCandidate = {
      ...makeCandidate(2),
      statusHint: 'UPCOMING',
      title: 'Processo Seletivo Simplificado — Analista de TI Temporário',
      detailText: 'Contratação temporária por tempo determinado para Analista de TI.',
    };
    expect(evaluateCandidateWithKeywords(tempUpcoming).matches).toBe(false);

    const nationalNoScNoRemote: ConcursoCandidate = {
      ...makeCandidate(3),
      fingerprint: 'br:ministerio-df',
      primarySourceKey: 'cnb_nacional',
      sourceKeys: ['cnb_nacional'],
      state: 'BR',
      city: null,
      statusHint: 'UPCOMING',
      title: 'Ministério da Cultura - Nacional',
      organization: 'Ministério da Cultura',
      snippet: 'Previsto para Analista de Tecnologia da Informação em Brasília - DF',
      detailText: 'Lotação exclusiva presencial em Brasília/DF.',
    };
    expect(evaluateCandidateWithKeywords(nationalNoScNoRemote).matches).toBe(false);

    const nationalWithHomeOffice: ConcursoCandidate = {
      ...nationalNoScNoRemote,
      fingerprint: 'br:serpro',
      title: 'SERPRO - Nacional',
      organization: 'SERPRO',
      snippet: 'Previsto para Analista de Tecnologia da Informação em regime de teletrabalho',
      detailText: 'Atuação em home office / teletrabalho em todo o Brasil.',
    };
    expect(evaluateCandidateWithKeywords(nationalWithHomeOffice).matches).toBe(true);
  });

  it('passes existingActiveConcursos context to Gemini and normalizes returned canonicalKey & mergeIntoConcursoId', async () => {
    let capturedUserJson = '';
    const fetchImpl = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        contents: Array<{ parts: Array<{ text: string }> }>;
      };
      capturedUserJson = body.contents[0]!.parts[0]!.text;
      return geminiOkResponse([
        {
          ...decisionPayload('sc:org-1'),
          canonicalKey: 'SC: SCGÁS',
          mergeIntoConcursoId: 'existing-scgas-id',
        },
      ]);
    });

    const result = await verifyCandidatesWithGemini([makeCandidate(1)], {
      apiKey: 'test-key',
      interBatchDelayMs: 0,
      existingActiveConcursos: [
        {
          id: 'existing-scgas-id',
          canonicalKey: 'sc:scgas',
          title: 'SCGÁS - SC',
          organization: 'SCGÁS',
          status: 'OPEN',
          locationScope: 'SANTA_CATARINA',
          state: 'SC',
          city: 'Florianópolis',
          banca: 'IESES',
          roles: ['Analista de Sistemas'],
          registrationEnd: '2027-01-15',
          sourceUrls: ['https://pciconcursos.com.br/noticias/scgas'],
        },
      ],
      fetchImpl,
    });

    expect(capturedUserJson).toContain('existingActiveConcursos');
    expect(capturedUserJson).toContain('existing-scgas-id');
    expect(result.decisions.get('sc:org-1')?.canonicalKey).toBe('sc:scgas');
    expect(result.decisions.get('sc:org-1')?.mergeIntoConcursoId).toBe('existing-scgas-id');
  });

  it('consolidates non-obvious legacy aliases via consolidateLegacyConcursosWithGemini and degrades gracefully when apiKey is missing', async () => {
    const active = [
      {
        id: 'c-a',
        canonicalKey: null,
        title: 'Companhia de Gás de Santa Catarina',
        organization: 'Companhia de Gás de Santa Catarina',
        status: 'OPEN' as const,
        locationScope: 'SANTA_CATARINA' as const,
        state: 'SC',
        city: 'Florianópolis',
        banca: 'IESES',
        roles: ['Analista de Sistemas'],
        registrationEnd: '2027-01-15',
        sourceUrls: ['https://concursosnobrasil.com/concursos/sc/companhia-gas'],
      },
      {
        id: 'c-b',
        canonicalKey: null,
        title: 'SCGÁS abre concurso',
        organization: 'SCGÁS',
        status: 'OPEN' as const,
        locationScope: 'SANTA_CATARINA' as const,
        state: 'SC',
        city: 'Florianópolis',
        banca: 'IESES',
        roles: ['Analista de Sistemas'],
        registrationEnd: '2027-01-15',
        sourceUrls: ['https://pciconcursos.com.br/noticias/scgas'],
      },
    ];

    const skipped = await consolidateLegacyConcursosWithGemini(active, { apiKey: '' });
    expect(skipped.canonicalKeysById.size).toBe(0);

    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      groupings: [
                        { concursoId: 'c-a', canonicalKey: 'SC: SCGÁS' },
                        { concursoId: 'c-b', canonicalKey: 'sc:scgas' },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await consolidateLegacyConcursosWithGemini(active, {
      apiKey: 'test-key',
      interBatchDelayMs: 0,
      fetchImpl,
    });
    expect(res.canonicalKeysById.get('c-a')).toBe('sc:scgas');
    expect(res.canonicalKeysById.get('c-b')).toBe('sc:scgas');
  });
});
