import {
  Bell,
  Eye,
  PieChart,
  TrendingDown,
  TrendingUp,
  type LucideIcon,
} from 'lucide-react';
import type { AppLanguage } from '@/i18n/language';
import type { AppRouteId } from '@/routes/manifest';
import type { NavNotificationCounts } from '@/hooks/useNavNotifications';

export type AppPageId = AppRouteId;
export type AppHeaderLanguage = AppLanguage;
export type { NavNotificationCounts };

export function formatNavBadgeCount(count: number): string {
  return count > 99 ? '99+' : String(count);
}

export interface InvestmentHeaderAction {
  id: string;
  label: string;
  icon: 'allocation' | 'planned-buys' | 'planned-sells' | 'watchlist' | 'corporate-events';
  badgeCount?: number;
  onSelect: () => void;
}

export const ACTION_ICONS: Record<InvestmentHeaderAction['icon'], LucideIcon> = {
  allocation: PieChart,
  'planned-buys': TrendingUp,
  'planned-sells': TrendingDown,
  watchlist: Eye,
  'corporate-events': Bell,
};

export const HEADER_COPY = {
  en: {
    appTitle: 'Finance Investment Manager',
    mainMenu: 'Main menu',
    mobileMenu: 'Navigation menu',
    drawerDescription: 'Navigate between sections, manage preferences, or sign out.',
    openMenu: 'Open menu',
    closeMenu: 'Close menu',
    navigation: 'Navigation',
    portfolioShortcuts: 'Portfolio shortcuts',
    preferences: 'Preferences',
    theme: 'Theme',
    lightTheme: 'Light',
    darkTheme: 'Dark',
    systemTheme: 'System',
    language: 'Language',
    english: 'English',
    portuguese: 'Português (Brasil)',
    signOut: 'Sign out',
    signingOut: 'Signing out...',
    signedInAs: 'Signed in as',
    unreadNotifications: (count: number) =>
      count === 1 ? '1 notification' : `${String(count)} notifications`,
    menuHasNotifications: (count: number) =>
      count === 1
        ? 'Open menu (1 notification)'
        : `Open menu (${String(count)} notifications)`,
  },
  pt: {
    appTitle: 'Finance Investment Manager',
    mainMenu: 'Menu principal',
    mobileMenu: 'Menu de navegação',
    drawerDescription: 'Navegue entre as seções, ajuste preferências ou encerre a sessão.',
    openMenu: 'Abrir menu',
    closeMenu: 'Fechar menu',
    navigation: 'Navegação',
    portfolioShortcuts: 'Atalhos da carteira',
    preferences: 'Preferências',
    theme: 'Tema',
    lightTheme: 'Claro',
    darkTheme: 'Escuro',
    systemTheme: 'Sistema',
    language: 'Idioma',
    english: 'English',
    portuguese: 'Português (Brasil)',
    signOut: 'Sair',
    signingOut: 'Saindo...',
    signedInAs: 'Conectado como',
    unreadNotifications: (count: number) =>
      count === 1 ? '1 notificação' : `${String(count)} notificações`,
    menuHasNotifications: (count: number) =>
      count === 1
        ? 'Abrir menu (1 notificação)'
        : `Abrir menu (${String(count)} notificações)`,
  },
} as const;
