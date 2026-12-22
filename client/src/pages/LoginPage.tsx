import React, { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/auth-context';
import type { LocationService } from '@/components/RouteGuard';
import { getSafeReturnTo } from '@/lib/safe-return-to';
import { ThemeToggle } from '@/components/ThemeToggle';

const loginSchema = z.object({
  username: z
    .string()
    .min(3, 'Minimum 3 characters')
    .max(50, 'Maximum 50 characters'),
  password: z
    .string()
    .min(8, 'Minimum 8 characters')
    .max(128, 'Maximum 128 characters'),
});

type LoginForm = z.infer<typeof loginSchema>;

function getReturnTo(search: string): string | null {
  const params = new URLSearchParams(search);
  return getSafeReturnTo(params.get('returnTo'), window.location.origin);
}

function toServerErrorMessage(err: unknown): string {
  if (!(err instanceof Error)) return 'Service unavailable. Please try again later.';

  if (err.message === 'Invalid credentials') {
    return 'Invalid credentials';
  }
  if (err.message.includes('Too many login attempts')) {
    return 'Too many login attempts. Try again in 15 minutes.';
  }
  return 'Service unavailable. Please try again later.';
}

interface LoginFormViewProps {
  search: string;
  onRedirect: (target: string) => void;
}

function LoginFormView({ search, onRedirect }: LoginFormViewProps): React.JSX.Element {
  const { login } = useAuth();
  const [serverError, setServerError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<LoginForm>({
    resolver: zodResolver(loginSchema),
  });

  async function onSubmit(data: LoginForm): Promise<void> {
    setServerError(null);
    try {
      await login(data.username, data.password);
      onRedirect(getReturnTo(search) ?? '/');
    } catch (err) {
      const message = toServerErrorMessage(err);
      setServerError(message);

      if (message === 'Service unavailable. Please try again later.') {
        setValue('password', '');
      }
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-background p-4">
      <div className="fixed right-4 top-4 z-10">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-sm rounded-lg border bg-card p-6 shadow-sm">
        <h1 className="mb-6 text-center text-xl font-semibold">
          Finance Manager
        </h1>

        <form
          onSubmit={(e) => void handleSubmit(onSubmit)(e)}
          className="space-y-4"
          noValidate
        >
          <div className="space-y-1">
            <Label htmlFor="username">Username</Label>
            <Input
              id="username"
              type="text"
              autoComplete="username"
              aria-describedby={errors.username ? 'username-error' : undefined}
              {...register('username')}
            />
            {errors.username && (
              <p
                id="username-error"
                role="alert"
                className="text-sm text-destructive"
              >
                {errors.username.message}
              </p>
            )}
          </div>

          <div className="space-y-1">
            <Label htmlFor="password">Password</Label>
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              aria-describedby={errors.password ? 'password-error' : undefined}
              {...register('password')}
            />
            {errors.password && (
              <p
                id="password-error"
                role="alert"
                className="text-sm text-destructive"
              >
                {errors.password.message}
              </p>
            )}
          </div>

          {serverError && (
            <p
              role="alert"
              aria-live="polite"
              className="text-sm text-destructive"
            >
              {serverError}
            </p>
          )}

          <Button
            type="submit"
            className="w-full"
            disabled={isSubmitting}
            aria-busy={isSubmitting}
          >
            {isSubmitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                Signing in…
              </>
            ) : (
              'Sign in'
            )}
          </Button>
        </form>
      </div>
    </div>
  );
}

function RouterLoginPage(): React.JSX.Element {
  const location = useLocation();
  const navigate = useNavigate();

  return (
    <LoginFormView
      search={location.search}
      onRedirect={(target) => {
        void navigate(target, { replace: true });
      }}
    />
  );
}

export function LoginPage({
  locationService,
}: {
  locationService?: LocationService;
} = {}): React.JSX.Element {
  if (locationService) {
    return (
      <LoginFormView
        search={locationService.getSearch()}
        onRedirect={(target) => {
          locationService.replace(target);
        }}
      />
    );
  }
  return <RouterLoginPage />;
}
