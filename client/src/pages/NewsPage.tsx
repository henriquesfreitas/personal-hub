import React, { useState } from 'react';
import {
  Ban,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  ExternalLink,
  Loader2,
  Newspaper,
  RefreshCw,
  Rss,
} from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { Button } from '@/components/ui/button';
import { useNewsFeed } from '@/hooks/useNews';
import { getInitialAppLanguage, saveAppLanguage, type AppLanguage } from '@/i18n/language';
import { BASE_URL } from '@/services/api-client';
import type {
  ExcludedNewsFeedItem,
  NewsFeedItem,
  NewsFeedSourceId,
} from '@/services/news-api-client';

type NewsLanguage = AppLanguage;
type NewsView = 'included' | 'excluded' | 'xml';

const LANGUAGE_STORAGE_KEY = 'finance-manager:news-language';

interface SourceMeta {
  id: NewsFeedSourceId;
  label: string;
  feedPath: string;
}

const SOURCES: readonly SourceMeta[] = [
  { id: 'infomoney', label: 'InfoMoney', feedPath: '/news/feed' },
  { id: 'tecnoblog', label: 'Tecnoblog', feedPath: '/news/feed/tecnoblog' },
  { id: 'tudocelular', label: 'TudoCelular', feedPath: '/news/feed/tudocelular' },
];

const copy = {
  en: {
    title: 'News RSS',
    sourcesLabel: 'RSS feeds',
    subtitleBySource: {
      infomoney:
        'Current InfoMoney stories, showing what stays in the public RSS feed and what the category filter removes.',
      tecnoblog:
        'Current Tecnoblog stories, showing what stays in the public RSS feed and what the promo and sponsored filter removes.',
      tudocelular:
        'Current TudoCelular stories, showing what stays in the public RSS feed and what the promo and security-patch filter removes.',
    },
    included: 'Included',
    excluded: 'Excluded',
    xml: 'XML feed',
    filter: 'Active filter',
    filterNoteBySource: {
      infomoney: 'Stories with any of these categories are removed from the filtered RSS.',
      tecnoblog:
        'Promo deals (/achados/) and sponsored posts (/publieditoriais/) are removed from the filtered RSS.',
      tudocelular:
        'Promo/deal posts and monthly security-patch update announcements are removed from the filtered RSS.',
    },
    publicRssUrl: 'Public RSS URL',
    copyUrl: 'Copy URL',
    copiedUrl: 'Copied',
    excludedNote: 'These stories are in the original feed but are removed from the filtered RSS.',
    excludedBy: 'Excluded by',
    lastBuildDate: 'Feed last built',
    openXml: 'Open raw filtered XML',
    refresh: 'Refresh',
    refreshing: 'Refreshing…',
    readMoreBySource: {
      infomoney: 'Read on InfoMoney',
      tecnoblog: 'Read on Tecnoblog',
      tudocelular: 'Read on TudoCelular',
    },
    loading: 'Loading news…',
    retry: 'Try again',
    error: 'Unable to load the news feed right now. Please try again.',
    noIncluded: 'No stories currently pass the filter.',
    noExcluded: 'No stories are currently excluded.',
    sourceFooterBySource: {
      infomoney: 'Source: InfoMoney RSS feed',
      tecnoblog: 'Source: Tecnoblog RSS feed',
      tudocelular: 'Source: TudoCelular RSS feed',
    },
  },
  pt: {
    title: 'Notícias RSS',
    sourcesLabel: 'Feeds RSS',
    subtitleBySource: {
      infomoney:
        'Notícias atuais do InfoMoney, mostrando o que entra no feed RSS público e o que o filtro de categorias remove.',
      tecnoblog:
        'Notícias atuais do Tecnoblog, mostrando o que entra no feed RSS público e o que o filtro de promoções e publieditoriais remove.',
      tudocelular:
        'Notícias atuais do TudoCelular, mostrando o que entra no feed RSS público e o que o filtro de promoções e pacotes de segurança remove.',
    },
    included: 'Incluídas',
    excluded: 'Excluídas',
    xml: 'Feed XML',
    filter: 'Filtro ativo',
    filterNoteBySource: {
      infomoney: 'Notícias com qualquer uma destas categorias são removidas do RSS filtrado.',
      tecnoblog:
        'Ofertas (/achados/) e publieditoriais (/publieditoriais/) são removidos do RSS filtrado.',
      tudocelular:
        'Ofertas/promoções e notícias de pacotes mensais de atualização de segurança são removidas do RSS filtrado.',
    },
    publicRssUrl: 'URL pública do RSS',
    copyUrl: 'Copiar URL',
    copiedUrl: 'Copiado',
    excludedNote: 'Estas notícias estão no feed original, mas são removidas do RSS filtrado.',
    excludedBy: 'Excluída por',
    lastBuildDate: 'Feed atualizado em',
    openXml: 'Abrir XML filtrado bruto',
    refresh: 'Atualizar',
    refreshing: 'Atualizando…',
    readMoreBySource: {
      infomoney: 'Ler no InfoMoney',
      tecnoblog: 'Ler no Tecnoblog',
      tudocelular: 'Ler no TudoCelular',
    },
    loading: 'Carregando notícias…',
    retry: 'Tentar novamente',
    error: 'Não foi possível carregar o feed de notícias agora. Tente novamente.',
    noIncluded: 'Nenhuma notícia passa pelo filtro agora.',
    noExcluded: 'Nenhuma notícia está excluída agora.',
    sourceFooterBySource: {
      infomoney: 'Fonte: feed RSS do InfoMoney',
      tecnoblog: 'Fonte: feed RSS do Tecnoblog',
      tudocelular: 'Fonte: feed RSS do TudoCelular',
    },
  },
} as const;

function initialLanguage(): NewsLanguage {
  return getInitialAppLanguage(LANGUAGE_STORAGE_KEY);
}

function initialSource(): NewsFeedSourceId {
  const param = new URLSearchParams(window.location.search).get('source');
  if (param === 'tecnoblog' || param === 'tudocelular') return param;
  return 'infomoney';
}

function buildPublicFeedUrl(feedPath: string): string {
  if (BASE_URL) {
    return `${BASE_URL}${feedPath}`;
  }
  return `${window.location.origin}${feedPath}`;
}

function formatDate(value: string | null, language: NewsLanguage): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(language === 'pt' ? 'pt-BR' : 'en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function StoryCard({
  item,
  language,
  source,
  matchedCategories,
}: {
  item: NewsFeedItem | ExcludedNewsFeedItem;
  language: NewsLanguage;
  source: NewsFeedSourceId;
  matchedCategories?: string[];
}): React.JSX.Element {
  const text = copy[language];
  const formattedDate = formatDate(item.publishedAt, language);
  const isExcluded = matchedCategories !== undefined;

  return (
    <li
      className={
        isExcluded
          ? 'rounded-xl border border-destructive/30 bg-destructive/5 p-5'
          : 'rounded-xl border bg-card p-5 shadow-sm'
      }
    >
      {isExcluded && matchedCategories.length > 0 && (
        <p className="mb-3 inline-flex flex-wrap items-center gap-1 rounded-full bg-destructive/10 px-2.5 py-1 text-xs font-medium text-destructive">
          <Ban className="size-3.5" aria-hidden="true" />
          {text.excludedBy}: {matchedCategories.join(', ')}
        </p>
      )}

      {item.categories.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-2" aria-label="Categories">
          {item.categories.map((category) => (
            <li
              key={category}
              className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground"
            >
              {category}
            </li>
          ))}
        </ul>
      )}

      <h2 className="text-lg font-semibold leading-snug">
        <a
          href={item.link}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-primary hover:underline"
        >
          {item.title}
        </a>
      </h2>

      {formattedDate && (
        <time
          dateTime={item.publishedAt ?? undefined}
          className="mt-1 block text-xs text-muted-foreground"
        >
          {formattedDate}
        </time>
      )}

      {item.summary && (
        <p className="mt-2 line-clamp-3 text-sm text-muted-foreground">{item.summary}</p>
      )}

      <a
        href={item.link}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
      >
        {text.readMoreBySource[source]}
        <ExternalLink className="size-3.5" aria-hidden="true" />
      </a>
    </li>
  );
}

export function NewsPage(): React.JSX.Element {
  const [language, setLanguage] = useState<NewsLanguage>(initialLanguage);
  const [source, setSource] = useState<NewsFeedSourceId>(initialSource);
  const [view, setView] = useState<NewsView>('included');
  const [copiedFeedUrl, setCopiedFeedUrl] = useState(false);
  const { data, isLoading, isError, isFetching, refetch } = useNewsFeed(source);
  const text = copy[language];

  const defaultFeedPath =
    source === 'tecnoblog'
      ? '/news/feed/tecnoblog'
      : source === 'tudocelular'
        ? '/news/feed/tudocelular'
        : '/news/feed';
  const feedPath = data?.feedPath ?? defaultFeedPath;
  const feedXmlUrl = buildPublicFeedUrl(feedPath);

  function handleLanguageChange(next: NewsLanguage): void {
    setLanguage(next);
    saveAppLanguage(next);
  }

  function handleSelectSource(nextSource: NewsFeedSourceId): void {
    setSource(nextSource);
    setCopiedFeedUrl(false);
    const url = new URL(window.location.href);
    if (nextSource === 'infomoney') {
      url.searchParams.delete('source');
    } else {
      url.searchParams.set('source', nextSource);
    }
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }

  async function handleCopyFeedUrl(): Promise<void> {
    try {
      await navigator.clipboard.writeText(feedXmlUrl);
      setCopiedFeedUrl(true);
      window.setTimeout(() => {
        setCopiedFeedUrl(false);
      }, 2000);
    } catch {
      setCopiedFeedUrl(false);
    }
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <AppHeader
        activePage="news"
        language={language}
        onLanguageChange={handleLanguageChange}
      />

      <main className="mx-auto max-w-4xl px-4 py-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Newspaper className="size-5 text-primary" aria-hidden="true" />
            <h1 className="text-xl font-semibold">{text.title}</h1>
          </div>

          <div
            role="group"
            aria-label={text.sourcesLabel}
            className="inline-flex rounded-xl border bg-muted/50 p-1"
          >
            {SOURCES.map((entry) => {
              const isSelected = entry.id === source;
              return (
                <Button
                  key={entry.id}
                  type="button"
                  size="sm"
                  variant={isSelected ? 'secondary' : 'ghost'}
                  aria-pressed={isSelected}
                  onClick={() => {
                    handleSelectSource(entry.id);
                  }}
                >
                  <Rss aria-hidden="true" />
                  {entry.label}
                </Button>
              );
            })}
          </div>
        </div>

        <p className="mt-2 text-sm text-muted-foreground">{text.subtitleBySource[source]}</p>

        {data?.lastBuildDate && (
          <p className="mt-1 text-xs text-muted-foreground">
            {text.lastBuildDate}: {formatDate(data.lastBuildDate, language)}
          </p>
        )}

        <section
          className="mt-5 rounded-xl border bg-card p-4"
          aria-labelledby="news-rss-url-heading"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="news-rss-url-heading"
              className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
            >
              {text.publicRssUrl}
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleCopyFeedUrl()}
              >
                {copiedFeedUrl ? (
                  <Check className="size-3.5 text-emerald-600" aria-hidden="true" />
                ) : (
                  <Copy className="size-3.5" aria-hidden="true" />
                )}
                {copiedFeedUrl ? text.copiedUrl : text.copyUrl}
              </Button>
              <a
                href={feedXmlUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
              >
                {text.openXml}
                <ExternalLink className="size-3.5" aria-hidden="true" />
              </a>
            </div>
          </div>
          <code className="mt-2 block break-all rounded-lg bg-muted px-3 py-2 text-xs text-foreground">
            {feedXmlUrl}
          </code>
        </section>

        {data && (
          <section
            className="mt-4 rounded-xl border bg-card p-4"
            aria-labelledby="news-filter-heading"
          >
            <h2
              id="news-filter-heading"
              className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
            >
              {text.filter}
            </h2>
            <ul className="mt-2 flex flex-wrap gap-2">
              {data.filter.map((category) => (
                <li
                  key={category}
                  className="rounded-full border bg-muted px-2.5 py-0.5 text-xs font-medium text-foreground"
                >
                  {category}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-muted-foreground">{text.filterNoteBySource[source]}</p>
          </section>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-b pb-3">
          <div className="flex flex-wrap gap-1" role="group" aria-label={text.title}>
            <Button
              type="button"
              size="sm"
              variant={view === 'included' ? 'secondary' : 'ghost'}
              aria-pressed={view === 'included'}
              onClick={() => {
                setView('included');
              }}
            >
              <CheckCircle2 aria-hidden="true" />
              {text.included}
              {data ? <span className="tabular-nums">({data.included.length})</span> : null}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={view === 'excluded' ? 'secondary' : 'ghost'}
              aria-pressed={view === 'excluded'}
              onClick={() => {
                setView('excluded');
              }}
            >
              <Ban aria-hidden="true" />
              {text.excluded}
              {data ? <span className="tabular-nums">({data.excluded.length})</span> : null}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={view === 'xml' ? 'secondary' : 'ghost'}
              aria-pressed={view === 'xml'}
              onClick={() => {
                setView('xml');
              }}
            >
              <Code2 aria-hidden="true" />
              {text.xml}
            </Button>
          </div>

          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void refetch()}
            disabled={isFetching}
          >
            {isFetching ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw aria-hidden="true" />
            )}
            {isFetching ? text.refreshing : text.refresh}
          </Button>
        </div>

        {isLoading && (
          <div
            role="status"
            className="flex items-center justify-center gap-2 py-16 text-muted-foreground"
          >
            <Loader2 className="size-5 animate-spin" aria-hidden="true" />
            {text.loading}
          </div>
        )}

        {!isLoading && isError && (
          <div role="alert" className="flex flex-col items-center gap-3 py-16 text-center">
            <p className="text-sm text-muted-foreground">{text.error}</p>
            <Button type="button" size="sm" onClick={() => void refetch()} disabled={isFetching}>
              {isFetching ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw aria-hidden="true" />
              )}
              {text.retry}
            </Button>
          </div>
        )}

        {!isLoading &&
          !isError &&
          data &&
          view === 'included' &&
          (data.included.length > 0 ? (
            <ul className="mt-6 space-y-4">
              {data.included.map((item) => (
                <StoryCard key={item.id} item={item} language={language} source={source} />
              ))}
            </ul>
          ) : (
            <p className="py-16 text-center text-sm text-muted-foreground">{text.noIncluded}</p>
          ))}

        {!isLoading && !isError && data && view === 'excluded' && (
          <>
            <p className="mt-4 text-sm text-muted-foreground">{text.excludedNote}</p>
            {data.excluded.length > 0 ? (
              <ul className="mt-4 space-y-4">
                {data.excluded.map((item) => (
                  <StoryCard
                    key={item.id}
                    item={item}
                    language={language}
                    source={source}
                    matchedCategories={item.matchedCategories}
                  />
                ))}
              </ul>
            ) : (
              <p className="py-16 text-center text-sm text-muted-foreground">{text.noExcluded}</p>
            )}
          </>
        )}

        {!isLoading && !isError && data && view === 'xml' && (
          <pre className="mt-6 max-h-[70vh] overflow-auto whitespace-pre-wrap break-words rounded-xl border bg-muted p-4 text-xs leading-relaxed">
            {data.xml}
          </pre>
        )}

        <p className="mt-8 text-center text-xs text-muted-foreground">
          {text.sourceFooterBySource[source]}
        </p>
      </main>
    </div>
  );
}
