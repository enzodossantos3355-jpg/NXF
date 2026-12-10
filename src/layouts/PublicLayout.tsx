import React, { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { Menu, Shield, UserCircle, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useSiteContent } from '../context/SiteContext';
import { BrandMark } from '../components/common/BrandMark';
import { OfflineIndicator, PWAInstallButton } from '../components/common/PWAInstallButton';
import { isValidPublicHttpUrl } from '../lib/publicPortalHelpers';

const PUBLIC_NAV = [
  { to: '/', label: 'Início', exact: true },
  { to: '/equipes', label: 'Equipes' },
  { to: '/competitivo', label: 'Competitivo' },
  { to: '/noticias', label: 'Notícias' },
  { to: '/recrutamento', label: 'Recrutamento' },
  { to: '/sobre', label: 'Sobre' },
];

export function PublicLayout() {
  const { firebaseUser, capabilities } = useAuth();
  const { siteContent } = useSiteContent();
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuOpen]);

  const panelDestination = capabilities.isOfficialMember
    ? '/painel'
    : firebaseUser
      ? '/minha-conta'
      : '/entrar';

  const panelLabel = capabilities.isOfficialMember
    ? 'Painel NXF'
    : firebaseUser
      ? 'Minha Conta'
      : 'Entrar';

  const safeDiscordUrl = isValidPublicHttpUrl(siteContent.socialLinks?.discord)
    ? siteContent.socialLinks?.discord
    : null;
  const safeInstagramUrl = isValidPublicHttpUrl(siteContent.socialLinks?.instagram)
    ? siteContent.socialLinks?.instagram
    : null;

  return (
    <div className="min-h-screen bg-[#0D0D10] text-[#F8F8FA] flex flex-col">
      <header className="sticky top-0 z-40 h-16 bg-[#0D0D10]/95 backdrop-blur-md border-b border-white/10">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <Link
            to="/"
            className="flex items-center gap-3 shrink-0 group focus-visible:outline-none"
          >
            <BrandMark logoUrl={siteContent.brandLogoUrl} size="md" />
            <div className="leading-none">
              <span className="font-display font-bold text-xl tracking-wide text-white block group-hover:text-[#F8F8FA] transition-colors">
                NEXO FURY
              </span>
              <span className="text-[11px] font-mono-tabular text-[#EF3340] tracking-widest font-semibold">
                [NXF] ESPORTS
              </span>
            </div>
          </Link>

          <nav className="hidden md:flex items-center gap-1" aria-label="Navegação principal">
            {PUBLIC_NAV.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.exact}
                className={({ isActive }) =>
                  `relative px-3.5 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
                    isActive
                      ? 'text-white bg-[#15151A] after:content-[""] after:absolute after:inset-x-3 after:bottom-0 after:h-[2px] after:bg-[#DC172B] after:rounded-full'
                      : 'text-[#B4B4C0] hover:text-white hover:bg-[#15151A]/70'
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="hidden lg:block">
              <PWAInstallButton compact />
            </div>
            <Link
              to={panelDestination}
              className="inline-flex items-center gap-2 px-4 min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] text-white text-xs sm:text-sm font-semibold rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              {capabilities.isOfficialMember ? (
                <Shield className="w-4 h-4 shrink-0" />
              ) : (
                <UserCircle className="w-4 h-4 shrink-0" />
              )}
              {panelLabel}
            </Link>

            <button
              type="button"
              className="md:hidden min-w-[40px] min-h-[40px] flex items-center justify-center text-[#D4D4D8] hover:text-white rounded-md hover:bg-[#15151A]"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-label={menuOpen ? 'Fechar menu' : 'Abrir menu'}
              aria-expanded={menuOpen}
            >
              {menuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>
      </header>

      {menuOpen && (
        <div className="md:hidden bg-[#141419] border-b border-white/10 px-4 py-4 space-y-1.5 shadow-xl">
          {PUBLIC_NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.exact}
              onClick={() => setMenuOpen(false)}
              className={({ isActive }) =>
                `block px-3.5 py-2.5 min-h-[44px] flex items-center rounded-md text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-[#202027] text-white border-l-2 border-[#DC172B]'
                    : 'text-[#B4B4C0] hover:text-white hover:bg-[#1D1D24]'
                }`
              }
            >
              {item.label}
            </NavLink>
          ))}
          <div className="pt-3 border-t border-white/10 flex flex-wrap items-center gap-3">
            <PWAInstallButton />
            <Link
              to="/instalar"
              onClick={() => setMenuOpen(false)}
              className="text-xs font-medium text-[#B4B4C0] hover:text-white px-2 py-2"
            >
              Instalar app (PWA)
            </Link>
          </div>
        </div>
      )}

      <main className="flex-1">
        <Outlet />
      </main>

      <footer className="border-t border-white/10 bg-[#121216] mt-16">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-8">
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <BrandMark logoUrl={siteContent.brandLogoUrl} size="sm" />
              <span className="font-display font-bold text-lg text-white tracking-wide">
                NEXO FURY [NXF]
              </span>
            </div>
            <p className="text-sm text-[#B4B4C0] leading-relaxed">
              Organização profissional de Brawl Stars focada em competitividade, análise tática e formação de alto nível.
            </p>
          </div>

          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-white mb-3.5">
              Organização
            </h4>
            <ul className="space-y-2 text-sm text-[#B4B4C0]">
              <li>
                <Link to="/equipes" className="hover:text-white transition-colors">
                  Equipes e Elencos
                </Link>
              </li>
              <li>
                <Link to="/competitivo" className="hover:text-white transition-colors">
                  Campeonatos e Resultados
                </Link>
              </li>
              <li>
                <Link to="/noticias" className="hover:text-white transition-colors">
                  Notícias Oficiais
                </Link>
              </li>
              <li>
                <Link to="/sobre" className="hover:text-white transition-colors">
                  História e Governança
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-white mb-3.5">
              Acesso
            </h4>
            <ul className="space-y-2 text-sm text-[#B4B4C0]">
              <li>
                <Link to="/recrutamento" className="hover:text-white transition-colors">
                  Recrutamento e Vagas
                </Link>
              </li>
              <li>
                <Link to="/entrar" className="hover:text-white transition-colors">
                  Portal de Entrada
                </Link>
              </li>
              <li>
                <Link to="/instalar" className="hover:text-white transition-colors">
                  Instalar Aplicativo (PWA)
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-white mb-3.5">
              Comunidade
            </h4>
            <ul className="space-y-2 text-sm text-[#B4B4C0]">
              {safeDiscordUrl && (
                <li>
                  <a
                    href={safeDiscordUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:text-white transition-colors"
                  >
                    Discord Oficial
                  </a>
                </li>
              )}
              {safeInstagramUrl && (
                <li>
                  <a
                    href={safeInstagramUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:text-white transition-colors"
                  >
                    Instagram
                  </a>
                </li>
              )}
              <li className="text-xs text-[#9292A0] pt-1">
                © {new Date().getFullYear()} NEXO FURY [NXF] eSports.
              </li>
            </ul>
          </div>
        </div>
      </footer>

      <OfflineIndicator />
    </div>
  );
}
