import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { api, ApiClientError, markPasswordChangedNotice } from '../api/client';
import { passwordIssue, passwordIssueKey } from '../lib/password-policy';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../components/ui/card';
import { LoadingSpinner } from '../components/ui/loading-spinner';
import { DeveloperCredit } from '../components/ui/DeveloperCredit';
import { useSyncGuard } from '../lib/use-submission-guard';

/**
 * The one screen a temporary password may reach.
 *
 * The server issued that password and flags the account until it is replaced: every other route answers
 * 403 while the flag is up, so this page lives outside the shell and its only exits are changing the
 * password or signing out. A successful change revokes every session, this one included, which is why
 * success ends in a sign-out and the login page -- with a notice in `sessionStorage` explaining why --
 * instead of pretending the session survived.
 */
export function ChangePasswordPage() {
  const { t } = useTranslation();
  const { user, isLoading, logout } = useAuth();
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submitGuard = useSyncGuard();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <LoadingSpinner />
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  // Nothing to force here: an account whose password is already its own belongs in the app.
  if (!user.mustChangePassword) {
    return <Navigate to="/dashboard" replace />;
  }

  function handleSignOut() {
    logout();
    navigate('/login', { replace: true });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');

    if (newPassword === currentPassword) {
      setError(t('auth.passwordMustDiffer'));
      return;
    }
    const issue = passwordIssue(newPassword);
    if (issue) {
      setError(t(passwordIssueKey(issue)));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t('auth.passwordConfirmationMismatch'));
      return;
    }

    if (!submitGuard.tryAcquire()) return;
    setSubmitting(true);
    try {
      await api.post('/auth/change-password', { currentPassword, newPassword });
      // The change revoked this session too: sign out here and let the login page say why.
      markPasswordChangedNotice();
      logout();
      navigate('/login', { replace: true });
    } catch (err) {
      if (err instanceof ApiClientError && err.message) {
        setError(err.message);
      } else {
        setError(t('auth.changePasswordError'));
      }
    } finally {
      setSubmitting(false);
      submitGuard.release();
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <img
            src={`${import.meta.env.BASE_URL}logomarca.png.webp`}
            alt={t('app.name')}
            className="mx-auto mb-4 w-full max-w-[280px] h-auto"
          />
          <h1 className="text-2xl font-bold text-gray-800">{t('app.name')}</h1>
          <p className="mt-1 text-gray-500">{t('app.tagline')}</p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>{t('auth.changePasswordTitle')}</CardTitle>
            <CardDescription>{t('auth.changePasswordDesc', { username: user.username })}</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-4">
              {error && (
                <div
                  role="alert"
                  aria-live="assertive"
                  className="p-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-md"
                >
                  {error}
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="current-password" className="block text-sm font-medium text-gray-700">
                  {t('auth.temporaryPassword')}
                </label>
                <Input
                  id="current-password"
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                  autoFocus
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="new-password" className="block text-sm font-medium text-gray-700">
                  {t('auth.newPassword')}
                </label>
                <Input
                  id="new-password"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                  autoComplete="new-password"
                />
                <p className="text-xs text-gray-500">{t('auth.newPasswordHint')}</p>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="confirm-password" className="block text-sm font-medium text-gray-700">
                  {t('auth.confirmNewPassword')}
                </label>
                <Input
                  id="confirm-password"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  autoComplete="new-password"
                />
              </div>

              <Button type="submit" disabled={submitting} className="w-full" data-testid="change-password-submit">
                {submitting ? t('auth.changingPassword') : t('auth.changePassword')}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={submitting}
                className="w-full"
                onClick={handleSignOut}
                data-testid="change-password-sign-out"
              >
                {t('auth.signOut')}
              </Button>
            </form>
          </CardContent>
        </Card>
        <div className="mt-4 flex justify-center">
          <DeveloperCredit />
        </div>
      </div>
    </div>
  );
}
