import React, { useEffect, useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Bell,
  CalendarClock,
  LayoutDashboard,
  LogOut,
  Menu,
  Palette,
  Settings,
  Swords,
  UserCheck,
  UserCircle,
  Users,
  X,
} from 'lucide-react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { useAuth } from '../context/AuthContext';
import { useSiteContent } from '../context/SiteContext';
import { BrandMark } from '../components/common/BrandMark';
import { OfflineIndicator } from '../components/common/PWAInstallButton';
import { ROLE_LABELS } from '../lib/permissions';
import {
  buildPanelNavigation,
  resolveActiveNavItem,
  type NavIconKey,
} from '../lib/panelNavigation';

const NAV_ICONS: Record<NavIconKey, React.ComponentType<{ className?: string }>> = {
  dashboard: LayoutDashboard,
  organization: Users,
  competitive: Swords,
  trainings: CalendarClock,
  recruitment: UserCheck,
  notifications: Bell,
  studio: Palette,
  system: Settings,
  profile: UserCircle,
};

export function PrivateLayout() {
  const { firebaseUser, userDoc, capabilities, signOut } = useAuth();
  const { siteContent } = useSiteContent();
  const navigate = useNavigate();
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);

  const navGroups = useMemo(() => buildPanelNavigation(capabilities), [capabilities]);
  const activeItem = useMemo(
    () => resolveActiveNavItem(navGroups, location.pathname),
    [location.pathname, navGroups]
  );

  // Contador em tempo real de avisos não lidos para o usuário atual
  useEffect(() => {
    if (!firebaseUser) {
      setUnreadCount(0);
      return;
    }
    const q = query(
      collection(db, 'notifications'),
      where('recipientUid', '==', firebaseUser.uid),
      where('read', '==', false)
    );
    const unsub = onSnapshot(
      q,
      (snap) => setUnreadCount(snap.size),
      () => {
        // Silencioso caso haja falha transitória de rede ou índice
      }
    );
    return () => unsub();
  }, [firebaseUser]);

  // Fecha o menu recolhível em telas pequenas ao navegar ou pressionar Escape
  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen]);

  const handleLogout = async () => {
    await signOut();
    navigate('/');
  };

  const roleSummary =
    userDoc?.roles.map((r) => ROLE_LABELS[r] || r).join(' · ') || 'Membro';

  // Atalhos prioritários para a barra inferior no celular (máx. 4 itens para toque confortável)
  const mobileShortcuts = useMemo(() => {
    const flat = navGroups.flatMap((g) => g.items);
    const priorities = [
      '/painel',
      '/painel/organizacao',
      '/painel/competitivo',
      '/painel/treinamentos',
      '/painel/treinos',
      '/painel/notificacoes',
    ];
    const selected: typeof flat = [];
    for (const path of priorities) {
      const found = flat.find((item) => item.to === path);
      if (found && !selected.some((s) => s.to === found.to) && selected.length < 4) {
        selected.push(found);
      }
    }
    return selected.map((item) => ({
      ...item,
      shortLabel:
        item.to === '/painel'
          ? 'Início'
          : item.to === '/painel/organizacao'
            ? 'Equipes'
            : item.to === '/painel/competitivo'
              ? 'Competitivo'
              : item.to === '/painel/treinamentos' || item.to === '/painel/treinos'
                ? 'Treinos'
                : item.to === '/painel/notificacoes'
                  ? 'Avisos'
                  : item.label,
    }));
  }, [navGroups]);

  const renderSidebarNav = (onSelect?: () => void) => (
    <nav className="flex-1 px-3 py-4 space-y-6 overflow-y-auto" aria-label="Menu do painel">
      {navGroups.map((group) => (
        <div key={group.id} className="space-y-1">
          <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#9292A0]">
            {group.label}
          </p>
          {group.items.map((item) => {
            const Icon = NAV_ICONS[item.icon];
            const isNotifications = item.to === '/painel/notificacoes';
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                onClick={onSelect}
                className={({ isActive }) =>
                  `relative flex items-center justify-between gap-2 px-3 min-h-[42px] rounded-md text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-[#202027] text-white border border-white/12 shadow-sm before:content-[""] before:absolute before:left-0 before:top-2 before:bottom-2 before:w-[3px] before:rounded-r before:bg-[#DC172B]'
                      : 'text-[#B4B4C0] hover:text-white hover:bg-[#1B1B22] border border-transparent'
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <span className="flex items-center gap-3 min-w-0">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          isActive ? 'text-[#EF3340]' : 'text-[#9292A0]'
                        }`}
                      />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {isNotifications && unreadCount > 0 && (
                      <span
                        className="px-1.5 py-0.5 min-w-[20px] text-center rounded bg-[#DC172B] text-[11px] font-mono-tabular font-bold text-white leading-none shrink-0"
                        aria-label={`${unreadCount} avisos não lidos`}
                      >
                        {unreadCount > 99 ? '99+' : unreadCount}
                      </span>
                    )}
                  </>
                )}
              </NavLink>
            );
          })}
        </div>
      ))}
    </nav>
  );

  const renderSidebarFooter = () => (
    <div className="p-3.5 border-t border-white/10 space-y-2.5 bg-[#121216]">
      <div className="px-2.5 py-2 rounded-md bg-[#0D0D10] border border-white/8">
        <p className="text-sm font-semibold text-white truncate">
          {userDoc?.displayName || 'Integrante'}
        </p>
        <p className="text-xs text-[#B4B4C0] truncate mt-0.5">{roleSummary}</p>
        {userDoc?.code && (
          <p className="text-[11px] font-mono-tabular text-[#9292A0] mt-0.5">
            {userDoc.code}
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Link
          to="/"
          className="flex items-center justify-center gap-1.5 min-h-[38px] px-2 text-xs font-medium text-[#D4D4D8] hover:text-white bg-[#202027] hover:bg-[#2B2B35] border border-white/10 rounded-md transition-colors whitespace-nowrap"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Portal
        </Link>
        <button
          type="button"
          onClick={() => void handleLogout()}
          className="flex items-center justify-center gap-1.5 min-h-[38px] px-2 text-xs font-medium text-[#D4D4D8] hover:text-white bg-[#202027] hover:bg-[#DC172B] border border-white/10 hover:border-[#DC172B] rounded-md transition-colors whitespace-nowrap"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sair
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#0D0D10] text-[#F8F8FA] flex flex-col lg:flex-row">
      {/* Sidebar Desktop */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-[#141419] border-r border-white/10 z-30">
        <div className="h-16 px-4 flex items-center gap-3 border-b border-white/10">
          <BrandMark logoUrl={siteContent.brandLogoUrl} size="sm" />
          <div className="leading-tight min-w-0">
            <span className="font-display font-bold text-lg text-white block truncate tracking-wide">
              NXF PAINEL
            </span>
            <span className="text-[11px] text-[#9292A0] block truncate">
              {userDoc?.code || 'NEXO FURY'}
            </span>
          </div>
        </div>

        {renderSidebarNav()}
        {renderSidebarFooter()}
      </aside>

      {/* Menu Recolhível Mobile / Tablet (Drawer) */}
      {drawerOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 flex"
          role="dialog"
          aria-modal="true"
          aria-label="Navegação do painel"
        >
          <div
            className="fixed inset-0 bg-black/75 backdrop-blur-xs"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="relative w-72 max-w-[85vw] bg-[#141419] border-r border-white/12 flex flex-col h-full z-10 shadow-2xl">
            <div className="h-16 px-4 flex items-center justify-between border-b border-white/10">
              <div className="flex items-center gap-2.5 min-w-0">
                <BrandMark logoUrl={siteContent.brandLogoUrl} size="sm" />
                <span className="font-display font-bold text-lg text-white truncate tracking-wide">
                  NXF PAINEL
                </span>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Fechar menu"
                className="p-2 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-md text-[#B4B4C0] hover:text-white hover:bg-[#202027]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {renderSidebarNav(() => setDrawerOpen(false))}
            {renderSidebarFooter()}
          </aside>
        </div>
      )}

      {/* Área Principal */}
      <div className="flex-1 lg:pl-64 flex flex-col min-h-screen">
        {/* Barra Superior Compacta */}
        <header className="sticky top-0 z-30 h-14 bg-[#0D0D10]/95 backdrop-blur-md border-b border-white/10 px-4 lg:px-8 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Abrir menu do painel"
              className="lg:hidden min-w-[40px] min-h-[40px] -ml-1.5 flex items-center justify-center rounded-md text-[#D4D4D8] hover:text-white hover:bg-[#15151A]"
            >
              <Menu className="w-5 h-5" />
            </button>

            <div className="min-w-0 flex items-baseline gap-2">
              {activeItem && (
                <>
                  <span className="hidden sm:inline text-xs font-medium text-[#9292A0]">
                    {activeItem.group.label}
                  </span>
                  <span className="hidden sm:inline text-[#9292A0]">/</span>
                  <span className="text-sm font-semibold text-white truncate">
                    {activeItem.item.label}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Link
              to="/painel/notificacoes"
              aria-label={
                unreadCount > 0
                  ? `Avisos (${unreadCount} não lidos)`
                  : 'Avisos'
              }
              className="relative min-w-[40px] min-h-[40px] px-2.5 flex items-center justify-center gap-1.5 rounded-md text-[#B4B4C0] hover:text-white hover:bg-[#15151A] border border-transparent hover:border-white/10 transition-colors"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="px-1.5 py-0.5 min-w-[18px] text-center rounded bg-[#DC172B] text-[10px] font-mono-tabular font-bold text-white leading-none">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </Link>
            <Link
              to="/painel/perfil"
              className="hidden sm:inline-flex items-center gap-2 px-3 min-h-[36px] rounded-md bg-[#15151A] hover:bg-[#202027] border border-white/10 text-xs font-medium text-[#E4E4E7] hover:text-white transition-colors"
            >
              <UserCircle className="w-4 h-4 text-[#EF3340]" />
              <span className="max-w-[140px] truncate">
                {userDoc?.displayName || 'Perfil'}
              </span>
            </Link>
            <Link
              to="/"
              className="lg:hidden inline-flex items-center gap-1 px-2.5 min-h-[36px] rounded-md bg-[#15151A] border border-white/10 text-xs font-medium text-[#D4D4D8] hover:text-white"
            >
              Portal
            </Link>
          </div>
        </header>

        <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 pb-24 lg:pb-12">
          <Outlet />
        </main>
      </div>

      {/* Navegação Rápida Inferior (Mobile) */}
      <nav
        aria-label="Atalhos rápidos do painel"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#141419]/95 backdrop-blur-md border-t border-white/10 grid grid-cols-5 h-16"
      >
        {mobileShortcuts.map((item) => {
          const Icon = NAV_ICONS[item.icon];
          const isNotifications = item.to === '/painel/notificacoes';
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `relative flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors ${
                  isActive ? 'text-white' : 'text-[#9292A0] hover:text-white'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <span className="relative">
                    <Icon className={`w-4 h-4 ${isActive ? 'text-[#EF3340]' : ''}`} />
                    {isNotifications && unreadCount > 0 && (
                      <span className="absolute -top-1.5 -right-2.5 px-1 min-w-[14px] h-[14px] flex items-center justify-center rounded-full bg-[#DC172B] text-[9px] font-mono-tabular font-bold text-white">
                        {unreadCount > 9 ? '9+' : unreadCount}
                      </span>
                    )}
                  </span>
                  <span className="truncate max-w-full px-1">{item.shortLabel}</span>
                </>
              )}
            </NavLink>
          );
        })}
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="flex flex-col items-center justify-center gap-1 text-[11px] font-medium text-[#9292A0] hover:text-white transition-colors"
        >
          <Menu className="w-4 h-4" />
          <span>Menu</span>
        </button>
      </nav>

      <OfflineIndicator />
    </div>
  );
}
