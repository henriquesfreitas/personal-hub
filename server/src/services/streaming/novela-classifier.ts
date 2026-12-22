import type { StreamingMediaType, StreamingPlatform } from '../../generated/prisma/client.js';
import { normalizeText as normalizeAsciiLower } from '../../lib/text.js';

export interface ClassifyMediaTypeInput {
  baseMediaType: StreamingMediaType;
  title: string;
  originalTitle?: string | null;
  genres?: readonly string[];
  synopsis?: string | null;
  platformUrl?: string | null;
  justwatchUrl?: string | null;
  platforms?: readonly StreamingPlatform[];
}

const NOVELA_GENRE_TOKENS = new Set([
  'soap',
  'sop',
  'soap opera',
  'novela',
  'novelas',
  'telenovela',
  'telenovelas',
]);

/**
 * Unambiguous famous telenovelas (Brazilian, Mexican, Colombian, Turkish) that
 * can be identified across platforms without colliding with unrelated TV series.
 */
const UNIVERSAL_NOVELA_TITLES = new Set([
  'avenida brasil',
  'o clone',
  'senhora do destino',
  'vale tudo',
  'todas as flores',
  'beleza fatal',
  'verdades secretas',
  'cheias de charme',
  'chocolate com pimenta',
  'o cravo e a rosa',
  'o rei do gado',
  'mulheres apaixonadas',
  'mulheres de areia',
  'lacos de familia',
  'caminho das indias',
  'cordel encantado',
  'a forca do querer',
  'o outro lado do paraiso',
  'a dona do pedaco',
  'amor a vida',
  'fina estampa',
  'da cor do pecado',
  'alma gemea',
  'roque santeiro',
  'a proxima vitima',
  'terra nostra',
  'eta mundo bom',
  'totalmente demais',
  'amor de mae',
  'terra e paixao',
  'vai na fe',
  'mar do sertao',
  'alem da ilusao',
  'garota do momento',
  'volta por cima',
  'no rancho fundo',
  'familia e tudo',
  'guerreiros do sol',
  'dona beja',
  'dona de mim',
  'mania de voce',
  'salve jorge',
  'a regra do jogo',
  'escrava isaura',
  'a escrava isaura',
  'rainha da sucata',
  'que rei sou eu',
  'o salvador da patria',
  'brega e chique',
  'brega & chique',
  'selva de pedra',
  'a gata comeu',
  'irmaos coragem',
  'pecado capital',
  'o bem-amado',
  'o bem amado',
  'dancin days',
  'malhacao',
  'a usurpadora',
  'la usurpadora',
  'maria do bairro',
  'maria la del barrio',
  'marimar',
  'betty a feia',
  'yo soy betty la fea',
  'a feia mais bela',
  'cafe com aroma de mulher',
  'cafe con aroma de mujer',
  'a rainha do flow',
  'la reina del flow',
  'forca de mulher',
  'kadin',
  'fatmagul',
  'kara sevda',
  'amor sem fim',
  'sen cal kapimi',
  'sera isso amor',
  'bir zamanlar cukurova',
  'terra amarga',
  'sadakatsiz',
  'iludida',
  'yargi',
  'segredos de familia',
  'erkenci kus',
  'a sonhadora',
  'kara para ask',
  'amor de contrabando',
  'mucize doktor',
  'um milagre',
  'hercai',
  'os dez mandamentos',
  'as aventuras de poliana',
  'cumplices de um resgate',
  'xica da silva',
]);

/**
 * Globo / Globoplay novelas whose titles could theoretically collide with an
 * international show's localized Portuguese name (e.g. "Império" vs "Empire",
 * "América" vs "America", "A Viagem" vs "The Journey"). Matched only when the
 * title is on GLOBOPLAY AND its original title is absent or matches the
 * Portuguese/novela title rather than an unrelated English series name.
 */
const GLOBOPLAY_NOVELA_TITLES = new Set([
  ...UNIVERSAL_NOVELA_TITLES,
  'pantanal',
  'renascer',
  'tieta',
  'gabriela',
  'cabocla',
  'a viagem',
  'a favorita',
  'por amor',
  'historia de amor',
  'anjo mau',
  'imperio',
  'america',
  'celebridade',
  'belissima',
  'passione',
  'viver a vida',
  'paraiso',
  'paraiso tropical',
  'paginas da vida',
  'a vida da gente',
  'duas caras',
  'insensato coracao',
  'morde e assopra',
  'morde & assopra',
  'escrito nas estrelas',
  'caras e bocas',
  'caras & bocas',
  'lado a lado',
  'flor do caribe',
  'amor eterno amor',
  'joia rara',
  'sangue bom',
  'guerra dos sexos',
  'em familia',
  'geracao brasil',
  'boogie oogie',
  'alto astral',
  'sete vidas',
  'babilonia',
  'i love paraisopolis',
  'velho chico',
  'haja coracao',
  'sol nascente',
  'a lei do amor',
  'rock story',
  'novo mundo',
  'pega pega',
  'deus salve o rei',
  'orgulho e paixao',
  'segundo sol',
  'o tempo nao para',
  'espelho da vida',
  'o setimo guardiao',
  'verao 90',
  'orfaos da terra',
  'bom sucesso',
  'eramos seis',
  'salve-se quem puder',
  'salve se quem puder',
  'nos tempos do imperador',
  'quanto mais vida melhor',
  'um lugar ao sol',
  'travessia',
  'amor perfeito',
  'fuzue',
  'elas por elas',
  'porto dos milagres',
  'kubanacan',
  'esperanca',
  'uga uga',
  'forca de um desejo',
  'torre de babel',
  'a indomada',
  'quatro por quatro',
  'fera ferida',
  'sonho meu',
  'pedra sobre pedra',
  'felicidade',
  'vamp',
  'top model',
  'cambalacho',
  'baila comigo',
  'agua viva',
  'saramandaia',
  'o astro',
  'o rebu',
  'o profeta',
  'sinha moca',
  'a padroeira',
  'estrela-guia',
  'estrela guia',
  'corpo dourado',
  'era uma vez',
  'meu bem querer',
  'suave veneno',
  'andando nas nuvens',
  'vila madalena',
  'esplendor',
  'um anjo caiu do ceu',
  'as filhas da mae',
  'desejos de mulher',
  'o beijo do vampiro',
  'sabor da paixao',
  'agora e que sao elas',
  'como uma onda',
  'a lua me disse',
  'cobras e lagartos',
  'cobras & lagartos',
  'pe na jaca',
  'sete pecados',
  'desejo proibido',
  'beleza pura',
  'ciranda de pedra',
  'tres irmas',
  'negocio da china',
  'cama de gato',
  'tempos modernos',
  'ti ti ti',
  'tititi',
  'araguaia',
  'aquele beijo',
  'alem do horizonte',
  'meu pedacinho de chao',
  'patria minha',
  'de corpo e alma',
  'o dono do mundo',
  'barriga de aluguel',
  'meu bem meu mal',
  'mico preto',
  'araponga',
  'lua cheia de amor',
  'o sexo dos anjos',
  'bebe a bordo',
  'fera radical',
  'vida nova',
  'sassaricando',
  'direito de amar',
  'hipertensao',
  'roda de fogo',
  'de quina pra lua',
  'um sonho a mais',
  'vereda tropical',
  'partido alto',
  'transas e caretas',
  'pao pao beijo beijo',
  'final feliz',
  'setimo sentido',
  'jogo da vida',
  'brilhante',
  'coracao alado',
  'plumas e paetes',
  'chega mais',
  'marron glace',
  'a sucessora',
  'pecado rasgado',
  'te contei',
  'o pulo do gato',
  'dona xepa',
  'locomotivas',
  'duas vidas',
  'estupido cupido',
  'o casarao',
  'escalada',
  'cuca legal',
  'fogo sobre terra',
  'o espigao',
  'supermanoela',
  'o semideus',
  'os ossos do barao',
  'carinhoso',
  'o primeiro amor',
  'bandeira 2',
  'o cafona',
  'minha doce namorada',
  'veu de noiva',
  'pai heroi',
  'louco amor',
  'mandala',
  'corpo a corpo',
  'salsa e merengue',
  'rebelde',
  'rubi',
  'teresa',
  'carrossel',
  'chiquititas',
  'floribella',
  'mae',
  'anne',
]);

function normalizeText(value: string): string {
  return normalizeAsciiLower(value)
    .replace(/[!?.,:'"`’“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasNovelaGenre(genres: readonly string[] | undefined): boolean {
  if (!genres || genres.length === 0) return false;
  return genres.some((genre) => NOVELA_GENRE_TOKENS.has(normalizeText(genre)));
}

function hasNovelaUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return /\/novelas?(?:\/|$|-)/i.test(url);
}

function hasNovelaSynopsis(synopsis: string | null | undefined): boolean {
  if (!synopsis) return false;
  const normalized = normalizeText(synopsis);
  if (/\b(?:telenovelas?|folhetim|soap opera)\b/.test(normalized)) {
    return true;
  }
  if (/\btrama das (?:seis|sete|oito|nove|onze|18h|19h|20h|21h|23h)\b/.test(normalized)) {
    return true;
  }
  // Match "novela(s)" while excluding literature references like "novela grafica"
  const withoutGraphicNovel = normalized.replace(/\bnovelas? graficas?\b/g, '');
  return /\bnovelas?\b/.test(withoutGraphicNovel);
}

function matchesKnownNovelaTitle(
  title: string,
  originalTitle: string | null | undefined,
  isGloboplay: boolean,
): boolean {
  const normTitle = normalizeText(title);
  const normOriginal = originalTitle ? normalizeText(originalTitle) : '';

  if (UNIVERSAL_NOVELA_TITLES.has(normTitle) || (normOriginal && UNIVERSAL_NOVELA_TITLES.has(normOriginal))) {
    return true;
  }

  if (!isGloboplay) {
    return false;
  }

  if (!GLOBOPLAY_NOVELA_TITLES.has(normTitle)) {
    return false;
  }

  // Disambiguation guard: if the show has a distinct originalTitle that is NOT itself a known novela
  // (e.g., an English show "Empire" localized as "Império"), do not misclassify it as a Brazilian novela.
  if (normOriginal && normOriginal !== normTitle && !GLOBOPLAY_NOVELA_TITLES.has(normOriginal)) {
    return false;
  }

  return true;
}

/**
 * Classifies a streaming title into MOVIE, SERIES, or NOVELA.
 * Movies are never reclassified; shows are promoted to NOVELA when genres, URLs,
 * synopsis cues, or known Globoplay/telenovela catalog titles identify them as novelas.
 */
export function classifyStreamingMediaType(input: ClassifyMediaTypeInput): StreamingMediaType {
  if (input.baseMediaType === 'MOVIE') {
    return 'MOVIE';
  }
  if (input.baseMediaType === 'NOVELA') {
    return 'NOVELA';
  }

  const isGloboplay = input.platforms?.includes('GLOBOPLAY') ?? false;

  if (
    hasNovelaGenre(input.genres) ||
    hasNovelaUrl(input.platformUrl) ||
    hasNovelaUrl(input.justwatchUrl) ||
    hasNovelaSynopsis(input.synopsis) ||
    matchesKnownNovelaTitle(input.title, input.originalTitle, isGloboplay)
  ) {
    return 'NOVELA';
  }

  return 'SERIES';
}
