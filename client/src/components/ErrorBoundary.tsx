import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getInitialAppLanguage } from '@/i18n/language';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

const ERROR_COPY = {
  en: {
    title: 'Something went wrong',
    description: 'An unexpected error interrupted this screen. Reload the page to continue.',
    reload: 'Reload page',
    retry: 'Try again',
  },
  pt: {
    title: 'Algo deu errado',
    description: 'Um erro inesperado interrompeu esta tela. Recarregue a página para continuar.',
    reload: 'Recarregar página',
    retry: 'Tentar novamente',
  },
} as const;

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Unhandled UI error:', {
      name: error.name,
      message: error.message,
      componentStack: info.componentStack,
    });
  }

  private readonly handleRetry = (): void => {
    this.setState({ hasError: false });
  };

  private readonly handleReload = (): void => {
    window.location.reload();
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const copy = ERROR_COPY[getInitialAppLanguage()];

    return (
      <div
        role="alert"
        className="flex min-h-screen items-center justify-center bg-background p-4 text-foreground"
      >
        <div className="w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-6 text-center shadow-sm">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
            <AlertTriangle aria-hidden="true" className="h-6 w-6" />
          </div>
          <div className="space-y-1">
            <h1 className="text-lg font-semibold">{copy.title}</h1>
            <p className="text-sm text-muted-foreground">{copy.description}</p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <Button type="button" variant="outline" onClick={this.handleRetry}>
              {copy.retry}
            </Button>
            <Button type="button" onClick={this.handleReload}>
              <RefreshCw aria-hidden="true" className="mr-2 h-4 w-4" />
              {copy.reload}
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
