import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Share2 } from 'lucide-react';
import { collection, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { formatFirestoreDate } from '../../lib/permissions';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../components/common/StateViews';
import { SafeImage } from '../../components/common/BrandMark';
import type { NewsArticle } from '../../types/nxf';

export function NewsPage() {
  const [articles, setArticles] = useState<NewsArticle[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    setLoading(true);
    setError('');
    const unsub = onSnapshot(
      query(
        collection(db, 'news'),
        where('status', '==', 'published'),
        orderBy('publishedAt', 'desc')
      ),
      (snap) => {
        setArticles(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<NewsArticle, 'id'>) }))
        );
        setLoading(false);
      },
      (err) => {
        setError(err.message || 'Não foi possível carregar as notícias publicadas.');
        setLoading(false);
      }
    );
    return () => unsub();
  }, [reloadKey]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-7">
      <div className="border-b border-white/10 pb-5 space-y-2">
        <p className="text-xs font-semibold text-[#EF3340] uppercase tracking-wider">
          Editorial NXF
        </p>
        <h1 className="font-display text-4xl sm:text-5xl font-bold text-white leading-tight">
          Notícias e Comunicados
        </h1>
        <p className="text-sm text-[#B4B4C0] max-w-2xl leading-relaxed">
          Cobertura oficial de torneios, movimentações de elenco e comunicados institucionais da Nexo Fury.
        </p>
      </div>

      {loading ? (
        <LoadingSkeleton rows={3} />
      ) : error ? (
        <ErrorState
          title="Falha ao carregar notícias"
          description={error}
          onRetry={() => setReloadKey((k) => k + 1)}
        />
      ) : articles.length === 0 ? (
        <EmptyState
          title="Nenhuma notícia publicada"
          description="As matérias publicadas pelo NXF Studio aparecerão aqui automaticamente."
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {articles.map((article) => (
            <Link
              key={article.id}
              to={`/noticias/${article.slug}`}
              className="group bg-[#15151A] border border-white/10 hover:border-[#DC172B]/55 rounded-lg overflow-hidden transition-colors flex flex-col justify-between"
            >
              <div>
                {article.coverImageUrl && (
                  <div className="overflow-hidden bg-[#0D0D10]">
                    <SafeImage
                      src={article.coverImageUrl}
                      alt={article.title}
                      className="h-44 w-full object-cover group-hover:scale-[1.02] transition-transform duration-300"
                    />
                  </div>
                )}
                <div className="p-5 space-y-2">
                  <p className="text-xs text-[#9292A0] font-mono-tabular">
                    <span className="text-[#EF3340] font-semibold">
                      {article.category || 'Editorial'}
                    </span>{' '}
                    · {formatFirestoreDate(article.publishedAt || article.createdAt)}
                  </p>
                  <h2 className="text-lg font-bold text-white leading-snug group-hover:text-[#F4F4F5]">
                    {article.title}
                  </h2>
                  <p className="text-xs text-[#B4B4C0] line-clamp-3 leading-relaxed">
                    {article.summary}
                  </p>
                </div>
              </div>
              <div className="px-5 py-3 border-t border-white/8 flex items-center justify-between text-xs font-medium text-[#B4B4C0] group-hover:text-white">
                <span>Ler matéria completa</span>
                <ArrowRight className="w-3.5 h-3.5 text-[#EF3340]" />
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export function NewsDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const [article, setArticle] = useState<NewsArticle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!slug) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    const unsub = onSnapshot(
      query(
        collection(db, 'news'),
        where('slug', '==', slug),
        where('status', '==', 'published')
      ),
      (snap) => {
        if (!snap.empty) {
          const d = snap.docs[0];
          const data = { id: d.id, ...(d.data() as Omit<NewsArticle, 'id'>) };
          setArticle(data);
          document.title = `${data.title} — NXF eSports`;
        } else {
          setArticle(null);
        }
        setLoading(false);
      },
      (err) => {
        setError(err.message || 'Não foi possível carregar esta matéria.');
        setLoading(false);
      }
    );
    return () => {
      unsub();
      document.title = 'NXF eSports — NEXO FURY | Brawl Stars Competitivo';
    };
  }, [slug, reloadKey]);

  const handleShare = async () => {
    const url = window.location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title: article?.title, url });
        return;
      } catch {
        // fallback para copiar link
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // ignora erro de clipboard indisponível
    }
  };

  if (loading) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10">
        <LoadingSkeleton rows={4} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10 space-y-4">
        <Link
          to="/noticias"
          className="inline-flex items-center gap-1.5 text-xs text-[#B4B4C0] hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Voltar às notícias
        </Link>
        <ErrorState
          title="Falha ao carregar matéria"
          description={error}
          onRetry={() => setReloadKey((k) => k + 1)}
        />
      </div>
    );
  }

  if (!article) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10 space-y-4">
        <Link
          to="/noticias"
          className="inline-flex items-center gap-1.5 text-xs text-[#B4B4C0] hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Voltar às notícias
        </Link>
        <EmptyState
          title="Matéria não encontrada"
          description="Este conteúdo não está disponível ou ainda não foi publicado."
        />
      </div>
    );
  }

  return (
    <article className="max-w-3xl mx-auto px-4 sm:px-6 py-10 space-y-6">
      <div className="flex items-center justify-between gap-4">
        <Link
          to="/noticias"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B4B4C0] hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Notícias
        </Link>
        <button
          type="button"
          onClick={() => void handleShare()}
          className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] bg-[#15151A] border border-white/12 rounded-md text-xs font-medium text-white hover:bg-[#202027] transition-colors"
        >
          <Share2 className="w-3.5 h-3.5 text-[#EF3340]" />
          {copied ? 'Link copiado' : 'Compartilhar'}
        </button>
      </div>

      <header className="space-y-3 border-b border-white/10 pb-6">
        <p className="text-xs font-mono-tabular text-[#B4B4C0]">
          <span className="text-[#EF3340] font-semibold">
            {article.category || 'Editorial'}
          </span>{' '}
          · {formatFirestoreDate(article.publishedAt || article.createdAt)}
          {article.authorName ? ` · Por ${article.authorName}` : ''}
        </p>
        <h1 className="font-display text-3xl sm:text-5xl font-bold text-white leading-tight text-balance">
          {article.title}
        </h1>
        <p className="text-base text-[#B4B4C0] leading-relaxed">{article.summary}</p>
      </header>

      {article.coverImageUrl && (
        <SafeImage
          src={article.coverImageUrl}
          alt={article.title}
          className="w-full max-h-[440px] object-cover rounded-lg border border-white/10"
        />
      )}

      <div className="text-sm sm:text-base text-[#E4E4E7] leading-7 whitespace-pre-wrap">
        {article.content}
      </div>
    </article>
  );
}
