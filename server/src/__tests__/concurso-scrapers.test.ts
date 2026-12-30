import { describe, expect, it, vi } from 'vitest';
import {
  PCI_CONCURSOS_TARGETS,
  parseBrazilianDate,
  parsePciConcursosHtml,
  safeResolveUrl,
  scrapePciTarget,
} from '../services/concursos/scrapers/pci-concursos-scraper.js';
import {
  CONCURSOS_NO_BRASIL_TARGETS,
  parseConcursosNoBrasilHtml,
  scrapeConcursosNoBrasilTarget,
} from '../services/concursos/scrapers/concursos-no-brasil-scraper.js';

describe('parseBrazilianDate', () => {
  it('parses DD/MM/YYYY dates into ISO format', () => {
    expect(parseBrazilianDate('Inscrições até 25/01/2027')).toBe('2027-01-25');
  });

  it('parses short "até DD/MM" rolling over year near December', () => {
    const ref = new Date('2026-12-13T12:00:00Z');
    expect(parseBrazilianDate('até 15/01', ref)).toBe('2027-01-15');
  });

  it('returns null for invalid dates', () => {
    expect(parseBrazilianDate('até 31/02/2027')).toBeNull();
  });
});

describe('safeResolveUrl', () => {
  const baseUrl = 'https://www.pciconcursos.com.br/concursos/sul/';

  it('allows relative and http/https URLs', () => {
    expect(safeResolveUrl('/noticias/test', baseUrl)).toBe(
      'https://www.pciconcursos.com.br/noticias/test',
    );
    expect(safeResolveUrl('https://www.pciconcursos.com.br/a', baseUrl)).toBe(
      'https://www.pciconcursos.com.br/a',
    );
  });

  it('rejects non-http(s) schemes, fragments, credentials, and non-standard ports', () => {
    expect(safeResolveUrl('#section', baseUrl)).toBeNull();
    expect(safeResolveUrl('javascript:alert(1)', baseUrl)).toBeNull();
    expect(safeResolveUrl('JAVASCRIPT:alert(1)', baseUrl)).toBeNull();
    expect(safeResolveUrl('data:text/html,<script>alert(1)</script>', baseUrl)).toBeNull();
    expect(safeResolveUrl('vbscript:msgbox(1)', baseUrl)).toBeNull();
    expect(safeResolveUrl('https://user:pass@www.pciconcursos.com.br/a', baseUrl)).toBeNull();
    expect(safeResolveUrl('https://www.pciconcursos.com.br:8443/a', baseUrl)).toBeNull();
  });
});

describe('PCI Concursos scraper', () => {
  const scTarget = PCI_CONCURSOS_TARGETS[0]!;
  const tiTarget = PCI_CONCURSOS_TARGETS.find((t) => t.sourceKey === 'pci_ti')!;

  it('extracts only Santa Catarina listings when onlyState is SC', () => {
    const html = `
      <div class="uf" id="PR">PARANÁ</div>
      <div class="ca">
        <a href="/noticias/prefeitura-curitiba-pr" title="Prefeitura de Curitiba - PR">Prefeitura de Curitiba - PR</a>
        <div class="cc">PR</div>
        <div class="cd">Analista de TI - R$ 8.000,00 - 2 vagas</div>
        <div class="ce">até 20/01/2027</div>
      </div>
      <div class="ua" id="SC"><div class="uf">SANTA CATARINA</div></div>
      <div class="na">
        <div class="ca"><a href="/noticias/prefeitura-tubarao-sc" title="Prefeitura de Tubarão - SC">Prefeitura de Tubarão - SC</a></div>
        <div class="cc">SC</div>
        <div class="cd">Analista de Sistemas - R$ 7.500,00 - 3 vagas</div>
        <div class="ce">até 30/01/2027</div>
      </div>
      <div class="ea">
        <div class="ca"><a href="/noticias/camara-sao-francisco-do-sul-sc" title="Câmara de São Francisco do Sul - SC">Câmara de São Francisco do Sul</a></div>
        <div class="cc">SC</div>
        <div class="cd">Analista de TI - R$ 6.200,00 - 1 vaga</div>
        <div class="ce">Prorrogado até 10/02/2027</div>
      </div>
    `;

    const items = parsePciConcursosHtml(html, scTarget);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      sourceKey: 'pci_sc',
      title: 'Prefeitura de Tubarão - SC',
      state: 'SC',
      city: 'Tubarão',
      statusHint: 'OPEN',
      salaryText: 'R$ 7.500,00',
      vacanciesText: '3 vagas',
      registrationEndHint: '2027-01-30',
      detailUrl: 'https://www.pciconcursos.com.br/noticias/prefeitura-tubarao-sc',
    });
    expect(items[1]).toMatchObject({
      sourceKey: 'pci_sc',
      title: 'Câmara de São Francisco do Sul - SC',
      organization: 'Câmara de São Francisco do Sul',
      state: 'SC',
      city: 'São Francisco do Sul',
      salaryText: 'R$ 6.200,00',
      vacanciesText: '1 vaga',
      registrationEndHint: '2027-02-10',
    });
  });

  it('extracts agency link text as organization and link title attribute as title on regional pages matching /cargos/*', () => {
    const html = `
      <div class="ua" id="SC"><div class="uf">SANTA CATARINA</div></div>
      <div class="na">
        <div class="ca">
          <a href="https://www.pciconcursos.com.br/noticias/scgas-sc-abre-concurso"
             title="SCGÁS - SC abre concurso público com salários de até R$ 10,2 mil em Florianópolis">
            SCGÁS - Companhia de Gás de Santa Catarina - SC
          </a>
        </div>
        <div class="cc">SC</div>
        <div class="cd">Analista de Sistemas - R$ 10.256,51 - 1 vaga</div>
        <div class="ce">até 15/01/2027</div>
      </div>
    `;

    const items = parsePciConcursosHtml(html, scTarget);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: 'SCGÁS - SC abre concurso público com salários de até R$ 10,2 mil em Florianópolis',
      organization: 'SCGÁS - Companhia de Gás de Santa Catarina - SC',
      state: 'SC',
    });
  });

  it('parses /cargos/* #pagina > ul.link-d + ul.link-i pairs and ignores sidebar aside links', () => {
    const html = `
      <div id="conteudo">
        <div id="pagina">
          <h1>Pesquisa por Cargos</h1>
          <ul class="link-d">
            <li>
              <a href="https://www.pciconcursos.com.br/noticias/ima-sc-abre-concurso-publico"
                 title="IMA - SC abre concurso público com 12 vagas e salários de até R$ 12.300,00"
                 class="noticia_desc n297116">IMA - Instituto do Meio Ambiente de Santa Catarina - SC</a>
            </li>
          </ul>
          <ul class="link-i">
            <li><a href="https://www.pciconcursos.com.br/concursos/vagas/analista-de-sistemas">ANALISTA DE SISTEMAS</a></li>
          </ul>
          <ul class="link-d"></ul>
          <ul class="link-i">
            <li><a href="https://www.pciconcursos.com.br/concursos/vagas/analista-de-ti">ANALISTA DE TI</a></li>
          </ul>
          <ul class="link-d">
            <li>
              <a href="https://www.pciconcursos.com.br/noticias/prefeitura-de-itu-sp-abre-concurso"
                 title="Prefeitura de Itu - SP abre concurso com 94 vagas"
                 class="noticia_desc n297117">Prefeitura de Itu - SP</a>
            </li>
          </ul>
          <ul class="link-i">
            <li><a href="https://www.pciconcursos.com.br/concursos/vagas/tecnico-em-informatica">TÉCNICO EM INFORMÁTICA</a></li>
          </ul>
          <aside>
            <ul class="link-d">
              <li><a href="https://www.pciconcursos.com.br/noticias/sidebar-highlight" class="n999">Sidebar Highlight</a></li>
            </ul>
          </aside>
        </div>
      </div>
    `;

    const items = parsePciConcursosHtml(html, tiTarget);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      sourceKey: 'pci_ti',
      title: 'IMA - SC abre concurso público com 12 vagas e salários de até R$ 12.300,00',
      organization: 'IMA - Instituto do Meio Ambiente de Santa Catarina - SC',
      detailUrl: 'https://www.pciconcursos.com.br/noticias/ima-sc-abre-concurso-publico',
      state: 'SC',
      statusHint: 'OPEN',
      salaryText: 'até R$ 12.300,00',
      vacanciesText: '12 vagas',
    });
    expect(items[0]?.snippet).toContain('Cargos: ANALISTA DE SISTEMAS, ANALISTA DE TI');
    expect(items[1]).toMatchObject({
      sourceKey: 'pci_ti',
      organization: 'Prefeitura de Itu - SP',
      state: 'SP',
      vacanciesText: '94 vagas',
    });
    expect(items[1]?.snippet).toContain('Cargos: TÉCNICO EM INFORMÁTICA');
  });

  it('returns WARNING when HTTP 200 yields zero parsed items', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response('<html><body><p>Challenge page</p></body></html>', { status: 200 }),
    );
    const result = await scrapePciTarget(scTarget, { fetchImpl });

    expect(result.status).toBe('WARNING');
    expect(result.httpStatus).toBe(200);
    expect(result.itemsScraped).toBe(0);
    expect(result.warningMessage).toContain('parsed 0 listings');
  });

  it('returns ERROR on HTTP failure', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('Forbidden', { status: 403 }));
    const result = await scrapePciTarget(scTarget, { fetchImpl });

    expect(result.status).toBe('ERROR');
    expect(result.httpStatus).toBe(403);
    expect(result.errorMessage).toContain('HTTP 403');
  });
});

describe('Concursos no Brasil scraper', () => {
  const scTarget = CONCURSOS_NO_BRASIL_TARGETS[0]!;

  it('distinguishes Abertos and Previstos tables', () => {
    const html = `
      <h2>Concursos Abertos em SC</h2>
      <table>
        <tbody>
          <tr>
            <td><a href="/concursos/sc/ciasc-sc/">CIASC - Analista de TI</a></td>
            <td>5</td>
            <td>Inscrições até 18/02/2027</td>
          </tr>
        </tbody>
      </table>
      <h2>Concursos Previstos em SC</h2>
      <table>
        <tbody>
          <tr>
            <td><a href="/concursos/sc/tce-sc/">TCE-SC Auditor de TI</a></td>
            <td>10</td>
            <td>Previsto</td>
          </tr>
        </tbody>
      </table>
    `;

    const items = parseConcursosNoBrasilHtml(html, scTarget);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      title: 'CIASC - Analista de TI',
      statusHint: 'OPEN',
      state: 'SC',
      registrationEndHint: '2027-02-18',
      vacanciesText: '5 vagas',
    });
    expect(items[1]).toMatchObject({
      title: 'TCE-SC Auditor de TI',
      statusHint: 'UPCOMING',
      state: 'SC',
    });
  });

  it('records network failures as ERROR', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('ETIMEDOUT'));
    const result = await scrapeConcursosNoBrasilTarget(scTarget, { fetchImpl });

    expect(result.status).toBe('ERROR');
    expect(result.httpStatus).toBeNull();
    expect(result.errorMessage).toContain('ETIMEDOUT');
  });
});
