/**
 * Regras de mídia para fotos de perfil da NXF eSports.
 * Aceita apenas imagens enviadas diretamente pelo fluxo interno (/api/media/<id>).
 * Links externos legados são ignorados na exibição para exibir o avatar padrão.
 */

const MANAGED_MEDIA_PATH_RE = /^\/api\/media\/([a-zA-Z0-9_-]{3,128})$/;

export function extractManagedMediaId(url?: string | null): string | null {
  const clean = String(url || '').trim();
  if (!clean) return null;

  const directMatch = MANAGED_MEDIA_PATH_RE.exec(clean);
  if (directMatch) return directMatch[1];

  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const pathMatch = MANAGED_MEDIA_PATH_RE.exec(parsed.pathname);
    return pathMatch ? pathMatch[1] : null;
  } catch {
    return null;
  }
}

export function isManagedProfileMediaUrl(url?: string | null): boolean {
  return extractManagedMediaId(url) !== null;
}

/**
 * Retorna a URL da foto de perfil somente quando ela pertence ao fluxo de upload
 * interno da NXF (/api/media/<id>). Contas antigas com link externo ou sem foto
 * retornam null para renderizar o avatar padrão.
 */
export function resolveProfileAvatarUrl(url?: string | null): string | null {
  const clean = String(url || '').trim();
  if (!clean) return null;
  return isManagedProfileMediaUrl(clean) ? clean : null;
}
