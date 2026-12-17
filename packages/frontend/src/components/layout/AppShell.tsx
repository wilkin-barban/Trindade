import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { DeveloperCredit } from '../ui/DeveloperCredit';
import { useTranslation } from 'react-i18next';
import { changeLanguage } from '../../i18n/config';
import { LucideMenu, LucideX, LayoutDashboard, ClipboardList, Truck, ShieldCheck, History, Share2, Layers, Calculator, Boxes, CalendarDays, Archive, FileClock, FileSearch, PackageMinus, ClipboardX, Warehouse } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { isSalidaVisible } from '../../lib/salida';
import { Button } from '../ui/button';


interface NavItemProps {
  href?: string;
  icon: ReactNode;
  label: string;
  disabled?: boolean;
  badge?: string;
  excludedActivePrefixes?: string[];
}

function NavItem({ href, icon, label, disabled, badge, excludedActivePrefixes = [] }: NavItemProps) {
  const location = useLocation();
  const isExcludedActivePath = excludedActivePrefixes.some(
    (prefix) => location.pathname === prefix || location.pathname.startsWith(prefix + '/')
  );
  const isActive = href
    ? !isExcludedActivePath &&
      (location.pathname === href || (href !== '/' && location.pathname.startsWith(href + '/'))) &&
      !(href === '/admin' && (location.pathname === '/admin/audit' || location.pathname.startsWith('/admin/audit/')))
    : false;

  if (disabled || !href) {
    return (
      <span className="flex min-h-[44px] items-center px-3.5 py-2.5 text-gray-500 rounded-lg cursor-not-allowed select-none">
        <span className="mr-3 h-4 w-4 opacity-50">{icon}</span>
        {label}
      </span>
    );
  }

  return (
    <Link
      to={href}
      className={`flex min-h-[44px] items-center px-3.5 py-2.5 rounded-lg transition-colors ${
        isActive
          ? 'bg-blue-50 text-blue-700 font-medium'
          : 'text-gray-700 hover:bg-gray-100'
      }`}
    >
      <span className="mr-3 h-4 w-4 shrink-0">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge && (
        <span className="ml-2 shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
          {badge}
        </span>
      )}
    </Link>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const { user, logout } = useAuth();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const closeSidebar = () => setSidebarOpen(false);

  return (
    <div className="flex h-[100dvh] bg-gray-50">
      {/* Mobile overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-20 bg-black/50 lg:hidden"
          onClick={closeSidebar}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-30 w-72 max-w-[85vw] transform bg-white shadow-lg transition-transform duration-200 ease-in-out lg:static lg:translate-x-0 flex flex-col ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between gap-2 h-16 px-4 sm:px-5 border-b border-gray-200 shrink-0">
          <h1 className="text-lg font-bold text-gray-800 truncate min-w-0">{t('app.name')}</h1>
          <Button
            variant="ghost"
            size="icon"
            onClick={closeSidebar}
            className="lg:hidden shrink-0"
            aria-label={t('ui.closeSidebar')}
          >
            <LucideX className="h-5 w-5" />
          </Button>
        </div>

        <nav className="px-4 py-3 space-y-1 overflow-y-auto flex-1" onClick={closeSidebar} aria-label={t('nav.menu')}>
          <NavItem href="/dashboard" icon={<LayoutDashboard className="h-4 w-4" />} label={t('nav.dashboard')} />

          <div className="px-3.5 pt-4 pb-1 text-xs font-semibold text-gray-500 uppercase tracking-wider">
            {t('nav.operations')}
          </div>
          <NavItem href="/reports" icon={<ClipboardList className="h-4 w-4" />} label={t('nav.reports')} />
          <NavItem
            href="/loading"
            icon={<Truck className="h-4 w-4" />}
            label={t('nav.loadingSchedule')}
            excludedActivePrefixes={['/loading/reports-history', '/loading/history']}
          />
          <NavItem href="/massas-launch" icon={<Layers className="h-4 w-4" />} label={t('nav.massasLaunch')} />
          {isSalidaVisible(user) && (
            <NavItem href="/salida" icon={<PackageMinus className="h-4 w-4" />} label={t('nav.salida')} />
          )}

          <div className="px-3.5 pt-4 pb-1 text-xs font-semibold text-gray-500 uppercase tracking-wider">
            {t('nav.histories')}
          </div>
          <NavItem href="/massas-history" icon={<CalendarDays className="h-4 w-4" />} label={t('nav.massasHistory')} />
          {isSalidaVisible(user) && (
            <NavItem href="/salida-history" icon={<ClipboardX className="h-4 w-4" />} label={t('nav.salidaHistory')} />
          )}
          <NavItem href="/loading/reports-history" icon={<FileClock className="h-4 w-4" />} label={t('nav.reportHistory')} />
          <NavItem href="/loading/history" icon={<History className="h-4 w-4" />} label={t('nav.loadingHistory')} />
          <NavItem href="/stock-history" icon={<Archive className="h-4 w-4" />} label={t('nav.stockHistory')} />

          <div className="px-3.5 pt-4 pb-1 text-xs font-semibold text-gray-500 uppercase tracking-wider">
            {t('nav.tools')}
          </div>
          <NavItem href="/assai-calculator" icon={<Calculator className="h-4 w-4" />} label={t('nav.assai')} />
          <NavItem href="/stock-calculator" icon={<Boxes className="h-4 w-4" />} label={t('nav.stock')} />
          <NavItem href="/compartir" icon={<Share2 className="h-4 w-4" />} label={t('nav.share')} />

          {(user?.role === 'Administrador' || user?.role === 'Trabalhador') && (
            <>
              <div className="px-3.5 pt-4 pb-1 text-xs font-semibold text-gray-500 uppercase tracking-wider">
                {t('nav.administration')}
              </div>
              <NavItem href="/admin" icon={<ShieldCheck className="h-4 w-4" />} label={t('nav.adminPanel')} />
              {user?.role === 'Administrador' && (
                <>
                  {/* Estoque sigue solo para el administrador y rotulado como no operativo (D2: solo exposición). */}
                  <NavItem href="/estoque" icon={<Warehouse className="h-4 w-4" />} label={t('nav.estoque')} badge={t('nav.nonOperational')} />
                  <NavItem href="/admin/audit" icon={<FileSearch className="h-4 w-4" />} label={t('nav.audit')} />
                </>
              )}
            </>
          )}
        </nav>

        {/* User footer */}
        <div className="p-4 border-t border-gray-200 bg-gray-50 shrink-0">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-medium text-gray-700 truncate">
                {user?.username}
              </div>
              <div className="text-xs text-gray-500">{user?.role}</div>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={logout}
            >
              {t('auth.signOut')}
            </Button>
          </div>
          <div className="mt-3 pt-2 border-t border-gray-200">
            <DeveloperCredit />
          </div>
        </div>
      </aside>

      {/* Main content area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Header */}
        <header className="flex items-center h-16 gap-2 px-4 sm:px-6 bg-white border-b border-gray-200 shadow-sm shrink-0">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setSidebarOpen(true)}
            className="lg:hidden shrink-0"
            aria-label={t('ui.openSidebar')}
          >
            <LucideMenu className="h-6 w-6" />
          </Button>
          <h2 className="text-base sm:text-xl font-semibold text-gray-800 truncate min-w-0">
            {t('app.header')}
          </h2>
          <div className="ml-auto flex items-center gap-2 shrink-0" aria-label={t('ui.switchLanguage')}>
            <Button
              variant={(i18n.resolvedLanguage || i18n.language || 'pt-BR').startsWith('pt') ? 'default' : 'outline'}
              size="sm"
              onClick={() => void changeLanguage('pt-BR')}
              className="h-11 min-w-[44px] px-3 text-xs font-semibold sm:h-8"
            >
              PT
            </Button>
            <Button
              variant={(i18n.resolvedLanguage || i18n.language || 'pt-BR').startsWith('es') ? 'default' : 'outline'}
              size="sm"
              onClick={() => void changeLanguage('es')}
              className="h-11 min-w-[44px] px-3 text-xs font-semibold sm:h-8"
            >
              ES
            </Button>
          </div>
        </header>

        {/* Page content */}
        <main className="app-scroll flex-1 overflow-auto p-4 md:p-6">{children}</main>
      </div>
        {/* Navegación diaria directa en el teléfono (D2): los cuatro módulos de planta sin abrir el menú.
            El resto vive agrupado en el menú lateral; rutas y roles no cambian. Su alto es
            --daily-nav-height (index.css): las barras de acción se anclan a esa variable, así que
            tocar el padding o el alto de los ítems obliga a tocarla a ella. */}
        <nav
          aria-label={t('nav.dailyNav')}
          data-testid="daily-bottom-nav"
          className="safe-bottom-bar fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-gray-200 bg-white/95 px-1 pt-1 backdrop-blur lg:hidden"
        >
          {[
            { href: '/dashboard', icon: <LayoutDashboard className="h-5 w-5" />, label: t('nav.dashboard') },
            { href: '/reports', icon: <ClipboardList className="h-5 w-5" />, label: t('nav.reports') },
            { href: '/loading', icon: <Truck className="h-5 w-5" />, label: t('nav.shortLoading') },
            { href: '/massas-launch', icon: <Layers className="h-5 w-5" />, label: t('nav.shortMassas') },
            ...(isSalidaVisible(user)
              ? [{ href: '/salida', icon: <PackageMinus className="h-5 w-5" />, label: t('nav.shortSalida') }]
              : [{ href: '/compartir', icon: <Share2 className="h-5 w-5" />, label: t('nav.share') }]),
          ].map((item) => (
            <Link
              key={item.href}
              to={item.href}
              className="flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100"
            >
              {item.icon}
              <span className="max-w-full truncate">{item.label}</span>
            </Link>
          ))}
        </nav>
    </div>
  );
}
