import { Suspense, lazy, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { DeviceProvider, useDevice } from './contexts/DeviceContext';
import { AndroidAppGate } from './components/aero/AndroidAppGate';
import { androidGateDecision, readAndroidBypass } from './lib/android-gate';
import { AppShell } from './components/layout/AppShell';
import { LoadingSpinner } from './components/ui/loading-spinner';
import { AssaiCalculatorPage } from './pages/AssaiCalculatorPage';
import { LoginPage } from './pages/LoginPage';
import { ChangePasswordPage } from './pages/ChangePasswordPage';
import { StockCalculatorPage } from './pages/StockCalculatorPage';
import { SalidaRoute } from './pages/salida/SalidaRoute';
import { StockHistoryPage } from './pages/StockHistoryPage';
import { SetupPage } from './pages/SetupPage';
import { api } from './api/client';

const DashboardPage = lazy(() => import('./pages/DashboardPage').then(m => ({ default: m.DashboardPage })));
const ReportsPage = lazy(() => import('./pages/ReportsPage').then(m => ({ default: m.ReportsPage })));
const ReportHistoryPage = lazy(() => import('./pages/ReportHistoryPage').then(m => ({ default: m.ReportHistoryPage })));
const ReportViewPage = lazy(() => import('./pages/ReportViewPage').then(m => ({ default: m.ReportViewPage })));
const LoadingSchedulePage = lazy(() => import('./pages/LoadingSchedulePage').then(m => ({ default: m.LoadingSchedulePage })));
const LoadingHistoryPage = lazy(() => import('./pages/LoadingHistoryPage').then(m => ({ default: m.LoadingHistoryPage })));
const ReportEditPage = lazy(() => import('./pages/ReportEditPage').then(m => ({ default: m.ReportEditPage })));
const LoadingEditPage = lazy(() => import('./pages/LoadingEditPage').then(m => ({ default: m.LoadingEditPage })));
const AdminDashboard = lazy(() => import('./pages/admin/AdminDashboard').then(m => ({ default: m.AdminDashboard })));
const AuditPage = lazy(() => import('./pages/admin/AuditPage').then(m => ({ default: m.AuditPage })));
const ShareAppPage = lazy(() => import('./pages/ShareAppPage').then(m => ({ default: m.ShareAppPage })));
const MassasLaunchPage = lazy(() => import('./pages/MassasLaunchPage').then(m => ({ default: m.MassasLaunchPage })));
const MassasHistoryPage = lazy(() => import('./pages/MassasHistoryPage').then(m => ({ default: m.MassasHistoryPage })));
const SalidaLaunchPage = lazy(() => import('./pages/salida/SalidaLaunchPage').then(m => ({ default: m.SalidaLaunchPage })));
const SalidaHistoryPage = lazy(() => import('./pages/salida/SalidaHistoryPage').then(m => ({ default: m.SalidaHistoryPage })));
const EstoquePage = lazy(() => import('./pages/EstoquePage').then(m => ({ default: m.EstoquePage })));

/**
 * The Android intercept, above the router because it is not about a page.
 *
 * A phone that lands on the web cannot reach the ERP, so the useful thing to show is how to get the app that
 * can. Everything else -- logging in, the setup gate, the routes -- stays behind this decision untouched.
 * The choice to continue in the browser is remembered here, not in the download screen, so the gate and the
 * screen cannot disagree about whether the operator asked to stay.
 */
function DeviceGate({ children }: { children: React.ReactNode }) {
  const device = useDevice();
  const [bypassed, setBypassed] = useState(readAndroidBypass);

  if (androidGateDecision(device, bypassed) === 'showDownload') {
    return <AndroidAppGate onContinueInBrowser={() => setBypassed(true)} />;
  }

  return <>{children}</>;
}

function LazyFallback() {
  return (
    <div className="flex items-center justify-center h-screen">
      <LoadingSpinner />
    </div>
  );
}

function LazyRoute({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<LazyFallback />}>{children}</Suspense>;
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return <LazyFallback />;
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  // A temporary password reaches nothing else: the shell itself would only collect 403s.
  if (user.mustChangePassword) {
    return <Navigate to="/change-password" replace />;
  }

  return (
    <AppShell>
      <LazyRoute>{children}</LazyRoute>
    </AppShell>
  );
}

function PublicRoute({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <LoadingSpinner />
      </div>
    );
  }

  if (user) {
    return <Navigate to={user.mustChangePassword ? '/change-password' : '/dashboard'} replace />;
  }

  return <>{children}</>;
}

function SetupGate({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const [required, setRequired] = useState<boolean | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void api.get<{ setupRequired: boolean }>('/auth/setup/status')
      .then(r => { if (active) setRequired(r.setupRequired); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [attempt]);
  if (error) return <main className="min-h-screen flex flex-col items-center justify-center gap-4" role="alert">
    <p>{t('setup.gateError')}</p>
    <button type="button" onClick={() => { setError(false); setAttempt(value => value + 1); }} className="underline">{t('setup.retry')}</button>
  </main>;
  if (required === null) return <LazyFallback />;
  if (required) return <SetupPage onComplete={() => setRequired(false)} />;
  return <>{children}</>;
}

export function App() {
  return (
    <AuthProvider>
      <DeviceProvider>
      <DeviceGate>
      <SetupGate><BrowserRouter basename={import.meta.env.BASE_URL}>
        <Routes>
          <Route
            path="/login"
            element={
              <PublicRoute>
                <LoginPage />
              </PublicRoute>
            }
          />
          {/* Outside the shell on purpose: while the flag is up this is the only screen the server allows. */}
          <Route path="/change-password" element={<ChangePasswordPage />} />
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <DashboardPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/reports"
            element={
              <ProtectedRoute>
                <ReportsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/loading/reports-history"
            element={
              <ProtectedRoute>
                <ReportHistoryPage />
              </ProtectedRoute>
            }
          />
          <Route path="/reports/history" element={<Navigate to="/loading/reports-history" replace />} />
          <Route
            path="/reports/:id"
            element={
              <ProtectedRoute>
                <ReportViewPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/reports/:id/edit"
            element={
              <ProtectedRoute>
                <ReportEditPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/stock-history"
            element={
              <ProtectedRoute>
                <StockHistoryPage />
              </ProtectedRoute>
            }
          />
          {/* La ruta vieja redirige: un enlace ya compartido no debe morir. */}
          <Route path="/stock/history" element={<Navigate to="/stock-history" replace />} />
          <Route
            path="/stock-calculator"
            element={
              <ProtectedRoute>
                <StockCalculatorPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/assai-calculator"
            element={
              <ProtectedRoute>
                <AssaiCalculatorPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/loading"
            element={
              <ProtectedRoute>
                <LoadingSchedulePage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/loading/history"
            element={
              <ProtectedRoute>
                <LoadingHistoryPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/loading/edit"
            element={
              <ProtectedRoute>
                <LoadingEditPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin"
            element={
              <ProtectedRoute>
                <AdminDashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/audit"
            element={
              <ProtectedRoute>
                <AuditPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/compartir"
            element={
              <ProtectedRoute>
                <ShareAppPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/massas-launch"
            element={
              <ProtectedRoute>
                <MassasLaunchPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/massas-history"
            element={
              <ProtectedRoute>
                <MassasHistoryPage />
              </ProtectedRoute>
            }
          />
          {/* Beta privada: la ruta y su histórico existen para `wilkin`, y el servidor es quien lo decide. */}
          <Route
            path="/salida"
            element={
              <ProtectedRoute>
                <SalidaRoute>
                  <SalidaLaunchPage />
                </SalidaRoute>
              </ProtectedRoute>
            }
          />
          <Route
            path="/salida-history"
            element={
              <ProtectedRoute>
                <SalidaRoute>
                  <SalidaHistoryPage />
                </SalidaRoute>
              </ProtectedRoute>
            }
          />
          <Route
            path="/estoque"
            element={
              <ProtectedRoute>
                <EstoquePage />
              </ProtectedRoute>
            }
          />
          <Route path="/compartilhar" element={<Navigate to="/compartir" replace />} />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </BrowserRouter></SetupGate>
      </DeviceGate>
      </DeviceProvider>
    </AuthProvider>
  );
}
