import { describe, expect, it, vi } from 'vitest';
import {
  buildConcursoFingerprint,
  enrichCandidatesWithDetailPages,
  extractDetailPageContent,
  isTemporaryOnlyText,
  matchesItPreFilter,
  matchesLocationPreFilter,
  prefilterAndDeduplicate,
} from '../services/concursos/concurso-prefilter.js';
import type { RawConcursoListing } from '../services/concursos/types.js';

function makeListing(overrides: Partial<RawConcursoListing> = {}): RawConcursoListing {
  return {
    sourceKey: 'pci_sc',
    sourceName: 'PCI Concursos — Santa Catarina',
    sourceUrl: 'https://www.pciconcursos.com.br/concursos/sul/',
    title: 'Prefeitura de Tubarão - SC',
    organization: 'Prefeitura de Tubarão - SC',
    detailUrl: 'https://www.pciconcursos.com.br/noticias/prefeitura-tubarao-sc',
    state: 'SC',
    city: 'Tubarão',
    statusHint: 'OPEN',
    snippet: 'Analista de Sistemas - Nível Superior - R$ 8.500,00',
    salaryText: 'R$ 8.500,00',
    vacanciesText: '2 vagas',
    registrationEndHint: '2027-01-30',
    bancaHint: null,
    ...overrides,
  };
}

describe('concurso pre-filter', () => {
  it('accepts Santa Catarina, Nacional, and remote listings while rejecting in-person other states', () => {
    expect(matchesLocationPreFilter(makeListing({ state: 'SC' }))).toBe(true);
    expect(matchesLocationPreFilter(makeListing({ sourceKey: 'pci_nacional', state: 'BR' }))).toBe(true);
    expect(
      matchesLocationPreFilter(
        makeListing({
          sourceKey: 'pci_ti',
          state: 'SP',
          city: null,
          title: 'Empresa Pública - SP',
          organization: 'Empresa Pública - SP',
          snippet: 'Desenvolvedor Full Stack em regime de teletrabalho 100% remoto',
        }),
      ),
    ).toBe(true);
    expect(
      matchesLocationPreFilter(
        makeListing({
          sourceKey: 'pci_ti',
          state: 'SP',
          city: null,
          title: 'Prefeitura de Campinas - SP',
          organization: 'Prefeitura de Campinas - SP',
          snippet: 'Analista de TI presencial em Campinas',
        }),
      ),
    ).toBe(false);
  });

  it('matches IT keywords and major upcoming agencies while rejecting unrelated non-IT listings', () => {
    expect(matchesItPreFilter(makeListing({ snippet: 'Analista de Sistemas de Informação' }))).toBe(true);
    expect(
      matchesItPreFilter(
        makeListing({
          sourceKey: 'pci_ti_analista',
          title: 'SCGÁS - SC',
          organization: 'SCGÁS - SC',
          state: 'SC',
          snippet: 'Vagas diversas',
        }),
      ),
    ).toBe(true);
    expect(
      matchesItPreFilter(
        makeListing({
          sourceKey: 'cnb_nacional',
          title: 'SERPRO',
          organization: 'SERPRO',
          state: 'BR',
          statusHint: 'UPCOMING',
          snippet: 'Concurso previsto para nível superior',
        }),
      ),
    ).toBe(true);
    expect(
      matchesItPreFilter(
        makeListing({
          title: 'Prefeitura de Laguna - SC',
          organization: 'Prefeitura de Laguna - SC',
          snippet: 'Professor de Educação Física e Motorista',
        }),
      ),
    ).toBe(false);
  });

  it('deduplicates the same concurso found on PCI Concursos and Concursos no Brasil', () => {
    const pci = makeListing({
      sourceKey: 'pci_sc',
      organization: 'Prefeitura de Tubarão - SC',
      statusHint: 'UPCOMING',
      salaryText: null,
    });
    const cnb = makeListing({
      sourceKey: 'cnb_sc',
      sourceName: 'Concursos no Brasil — Santa Catarina',
      detailUrl: 'https://concursosnobrasil.com/concursos/sc/prefeitura-de-tubarao/',
      organization: 'Concurso Prefeitura de Tubarão - SC',
      statusHint: 'OPEN',
      salaryText: 'R$ 9.000,00',
    });

    expect(buildConcursoFingerprint(pci)).toBe(buildConcursoFingerprint(cnb));
    const { candidates, matchedCountBySource } = prefilterAndDeduplicate([pci, cnb]);

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.sourceKeys).toEqual(['pci_sc', 'cnb_sc']);
    expect(candidates[0]?.statusHint).toBe('OPEN');
    expect(candidates[0]?.salaryText).toBe('R$ 9.000,00');
    expect(candidates[0]?.sources).toHaveLength(2);
    expect(matchedCountBySource.get('pci_sc')).toBe(1);
    expect(matchedCountBySource.get('cnb_sc')).toBe(1);
  });

  it('collapses same-URL PCI listings with different titles/states and cross-portal acronym aliases into one candidate', () => {
    const pciSc = makeListing({
      sourceKey: 'pci_sc',
      sourceName: 'PCI Concursos — Santa Catarina',
      title: 'SCGÁS - SC abre concurso público com salários de até R$ 10,2 mil em Florianópolis',
      organization: 'SCGÁS - SC abre concurso público com salários de até R$ 10,2 mil em Florianópolis',
      detailUrl: 'https://www.pciconcursos.com.br/noticias/scgas-sc-abre-concurso/',
      state: 'SC',
      city: 'Florianópolis',
      snippet: 'Analista de Sistemas e Software — R$ 10.256,51',
      salaryText: 'R$ 10.256,51',
    });
    const pciAnalista = makeListing({
      sourceKey: 'pci_ti_analista',
      sourceName: 'PCI Concursos — Analista de TI',
      title: 'SCGÁS - SC abre concurso público com salários de até R$ 10,2 mil em Florianópolis',
      organization: 'SCGÁS - Companhia de Gás de Santa Catarina - SC',
      detailUrl: 'http://pciconcursos.com.br/noticias/scgas-sc-abre-concurso?utm_source=cargos',
      state: null,
      city: null,
      snippet: 'Cargos: Analista de Sistemas e Software',
      salaryText: null,
    });
    const cnbSc = makeListing({
      sourceKey: 'cnb_sc',
      sourceName: 'Concursos no Brasil — Santa Catarina',
      title: 'SCGÁS',
      organization: 'SCGÁS',
      detailUrl: 'https://concursosnobrasil.com/concursos/sc/scgas/',
      state: 'SC',
      city: null,
      snippet: 'Analista de TI — Nível Superior',
      salaryText: null,
    });

    const { candidates } = prefilterAndDeduplicate([pciSc, pciAnalista, cnbSc]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.sourceKeys).toEqual(['pci_sc', 'pci_ti_analista', 'cnb_sc']);
    expect(candidates[0]?.organization).toBe('SCGÁS - Companhia de Gás de Santa Catarina - SC');
    expect(candidates[0]?.sources).toHaveLength(3);
    expect(candidates[0]?.sourceFingerprints.length).toBeGreaterThanOrEqual(2);
  });

  it('excludes temporary listings (temporário, PSS, ACT, tempo determinado) for both OPEN and UPCOMING while letting mixed permanent notices pass to AI', () => {
    const tempOpen = makeListing({
      organization: 'Prefeitura de Florianópolis - SC',
      title: 'Processo Seletivo Simplificado — Contratação Temporária Analista de TI',
      statusHint: 'OPEN',
      snippet: 'Analista de TI - contrato temporário por tempo determinado',
    });
    const tempUpcoming = makeListing({
      organization: 'SED SC',
      title: 'Processo Seletivo ACT 2027 - SC',
      statusHint: 'UPCOMING',
      snippet: 'Previsto para contratação em caráter temporário em Tecnologia da Informação',
    });
    const mixedPermanent = makeListing({
      organization: 'Prefeitura de Joinville - SC',
      title: 'Concurso Público e Processo Seletivo - Joinville SC',
      statusHint: 'OPEN',
      snippet: 'Analista de Sistemas - nível superior',
    });

    expect(isTemporaryOnlyText(tempOpen.title)).toBe(true);
    expect(isTemporaryOnlyText(`${tempUpcoming.title} ${tempUpcoming.snippet}`)).toBe(true);
    expect(isTemporaryOnlyText(`${mixedPermanent.title} ${mixedPermanent.snippet}`)).toBe(false);

    const { candidates } = prefilterAndDeduplicate([tempOpen, tempUpcoming, mixedPermanent]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.organization).toBe('Prefeitura de Joinville - SC');
  });

  it('does not auto-admit upcoming national agencies without historical SC vacancies or regular home office', () => {
    expect(
      matchesItPreFilter(
        makeListing({
          sourceKey: 'cnb_nacional',
          title: 'BNDES',
          organization: 'BNDES',
          state: 'BR',
          statusHint: 'UPCOMING',
          snippet: 'Concurso previsto para nível superior',
        }),
      ),
    ).toBe(false);
  });
});

describe('detail page extraction & enrichment', () => {
  it('extracts clean text and direct edital PDF URL', () => {
    const html = `
      <html>
        <body>
          <nav>Menu</nav>
          <article>
            <h1>Concurso CIASC SC</h1>
            <p>Requisitos: Graduação em Sistemas de Informação ou Ciência da Computação.</p>
            <a href="/arquivos/edital-ciasc-2027.pdf">Baixar Edital Completo</a>
          </article>
          <script>console.log('ignore')</script>
        </body>
      </html>
    `;
    const extracted = extractDetailPageContent(html, 'https://www.pciconcursos.com.br/noticias/ciasc');
    expect(extracted.text).toContain('Sistemas de Informação');
    expect(extracted.text).not.toContain('console.log');
    expect(extracted.editalUrl).toBe('https://www.pciconcursos.com.br/arquivos/edital-ciasc-2027.pdf');
  });

  it('tracks detail fetch successes and failures per source for allowlisted portals', async () => {
    const publicDns = vi.fn().mockResolvedValue([{ address: '104.21.10.20', family: 4 }]);
    const { candidates } = prefilterAndDeduplicate([
      makeListing({ detailUrl: 'https://www.pciconcursos.com.br/noticias/ok', organization: 'CIASC SC' }),
      makeListing({ detailUrl: 'https://www.pciconcursos.com.br/noticias/fail', organization: 'TCE SC' }),
    ]);

    const fetchImpl = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/ok')) {
        return new Response('<article>Cargo Analista TI - Sistemas de Informação</article>', { status: 200 });
      }
      return new Response('Timeout', { status: 504 });
    });

    const stats = await enrichCandidatesWithDetailPages(candidates, {
      fetchImpl,
      dnsLookup: publicDns,
    });
    expect(stats.fetchedBySource.get('pci_sc')).toBe(1);
    expect(stats.failedBySource.get('pci_sc')).toBe(1);
    expect(stats.failedUrls).toHaveLength(1);
  });

  it('blocks detail fetches to non-allowlisted domains, private IPs, and unsafe redirects', async () => {
    const publicDns = vi.fn().mockResolvedValue([{ address: '104.21.10.20', family: 4 }]);
    const { candidates } = prefilterAndDeduplicate([
      makeListing({ detailUrl: 'https://evil.example.com/noticias/ciasc', organization: 'CIASC SC' }),
      makeListing({ detailUrl: 'http://169.254.169.254/latest/meta-data/', organization: 'TCE SC' }),
      makeListing({ detailUrl: 'https://www.pciconcursos.com.br/noticias/redirect-evil', organization: 'ALESC SC' }),
    ]);

    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: 'https://attacker.example.com/steal' },
      }),
    );

    const stats = await enrichCandidatesWithDetailPages(candidates, {
      fetchImpl,
      dnsLookup: publicDns,
    });

    // Only the allowlisted initial URL should even reach fetchImpl; the other two fail pre-fetch,
    // and the redirect to attacker.example.com is blocked before following.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(stats.fetchedBySource.get('pci_sc')).toBeUndefined();
    expect(stats.failedBySource.get('pci_sc')).toBe(3);
    expect(stats.failedUrls).toHaveLength(3);
  });

  it('bounds detail page body reads to maxBodyBytes', async () => {
    const publicDns = vi.fn().mockResolvedValue([{ address: '104.21.10.20', family: 4 }]);
    const { candidates } = prefilterAndDeduplicate([
      makeListing({ detailUrl: 'https://www.pciconcursos.com.br/noticias/large', organization: 'CIASC SC' }),
    ]);

    const hugeHtml = `<article>${'X'.repeat(500)}TAIL_MARKER</article>`;
    const fetchImpl = vi.fn().mockResolvedValue(new Response(hugeHtml, { status: 200 }));

    const stats = await enrichCandidatesWithDetailPages(candidates, {
      fetchImpl,
      dnsLookup: publicDns,
      maxBodyBytes: 120,
    });

    expect(stats.fetchedBySource.get('pci_sc')).toBe(1);
    expect(candidates[0]?.detailText).not.toContain('TAIL_MARKER');
  });
});
