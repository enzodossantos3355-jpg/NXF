import React, { useState } from 'react';

function NxfEmblem() {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div
        className="h-12 w-12 rounded-lg bg-[#202027] border border-white/10 flex items-center justify-center shrink-0"
        aria-hidden="true"
      >
        <span className="font-display font-bold text-lg tracking-tight text-white">
          N<span className="text-[#DC172B]">F</span>
        </span>
      </div>
    );
  }

  return (
    <img
      src="/icon.svg"
      alt="NEXO FURY [NXF]"
      onError={() => setFailed(true)}
      className="h-12 w-12 rounded-lg border border-white/10 bg-[#0D0D10] shrink-0"
    />
  );
}

export default function App() {
  return (
    <div className="min-h-screen bg-[#0D0D10] nxf-hero-glow text-[#F8F8FA] flex flex-col justify-between px-6 py-10 sm:px-10 sm:py-14">
      <header className="w-full max-w-3xl mx-auto flex items-center gap-4">
        <NxfEmblem />
        <div className="min-w-0">
          <p className="font-display text-xl sm:text-2xl font-bold tracking-wide text-[#F8F8FA] leading-none">
            NXF eSports
          </p>
          <p className="text-xs text-[#9292A0] mt-1">
            NEXO FURY · Plataforma Oficial
          </p>
        </div>
      </header>

      <main className="w-full max-w-3xl mx-auto my-12 sm:my-16">
        <section
          aria-labelledby="discontinued-title"
          className="bg-[#15151A] border border-white/10 rounded-xl p-7 sm:p-12"
        >
          <p className="text-xs font-medium tracking-wider text-[#EF3340]">
            Comunicado oficial · Encerramento
          </p>

          <h1
            id="discontinued-title"
            className="font-display text-4xl sm:text-5xl font-bold text-[#F8F8FA] mt-3 leading-[1.08] [text-wrap:balance]"
          >
            Projeto descontinuado
          </h1>

          <p className="text-base sm:text-[17px] text-[#B4B4C0] leading-relaxed mt-5 max-w-2xl">
            Esta aplicação da NXF eSports (NEXO FURY) foi descontinuada e encontra-se
            permanentemente fora de operação. Todas as funcionalidades, rotas de acesso
            e integrações foram desativadas.
          </p>

          <hr className="border-t border-white/10 my-8" />

          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-6 text-sm">
            <div>
              <dt className="text-xs font-medium text-[#9292A0]">
                Situação da plataforma
              </dt>
              <dd className="text-[#F8F8FA] font-medium mt-1">
                Descontinuada permanentemente
              </dd>
            </div>

            <div>
              <dt className="text-xs font-medium text-[#9292A0]">
                Serviços desativados
              </dt>
              <dd className="text-[#F8F8FA] font-medium mt-1">
                Portal público, área de membros, painel administrativo e API
              </dd>
            </div>

            <div className="sm:col-span-2">
              <dt className="text-xs font-medium text-[#9292A0]">
                Aviso aos usuários
              </dt>
              <dd className="text-[#B4B4C0] leading-relaxed mt-1">
                Não é mais possível realizar login, consultar elencos, enviar candidaturas,
                registrar treinos ou gerenciar partidas por este endereço.
              </dd>
            </div>
          </dl>
        </section>
      </main>

      <footer className="w-full max-w-3xl mx-auto pt-4 border-t border-white/8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-[#9292A0]">
        <span>NXF eSports · NEXO FURY</span>
        <span>Projeto descontinuado — acesso encerrado</span>
      </footer>
    </div>
  );
}
