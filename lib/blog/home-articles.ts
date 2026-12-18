/** Published homepage articles are reused for this long. The cache key has no user id. */
export const homeArticleCacheSeconds = 10 * 60;

export type HomeArticle = {
  slug: string;
  title: string;
  excerpt: string | null;
  category: string;
  published_at: string | null;
};

export type HomeArticleResult = { ok: true; articles: HomeArticle[] } | { ok: false; articles: [] };

/** Quiet means there are no published articles. Unavailable means the read failed. */
export function homeArticlePresentation(result: HomeArticleResult): "articles" | "quiet" | "unavailable" {
  if (!result.ok) return "unavailable";
  return result.articles.length > 0 ? "articles" : "quiet";
}
