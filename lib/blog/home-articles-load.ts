import "server-only";

import { unstable_cache } from "next/cache";
import { createServiceClient } from "@/lib/supabase/service";
import { homeArticleCacheSeconds, type HomeArticle, type HomeArticleResult } from "@/lib/blog/home-articles";

const loadPublishedHomeArticles = unstable_cache(
  async (): Promise<HomeArticle[]> => {
    const supabase = createServiceClient();
    const { data, error } = await supabase
      .from("blog_posts")
      .select("slug, title, excerpt, category, published_at")
      .eq("status", "published")
      .order("published_at", { ascending: false })
      .limit(3);
    if (error) throw new Error("home articles unavailable");
    return (data ?? []) as HomeArticle[];
  },
  ["home-published-articles"],
  { revalidate: homeArticleCacheSeconds },
);

/** Published posts only. A failed read is not cached as an empty list. */
export async function loadHomeArticles(): Promise<HomeArticleResult> {
  try {
    const articles = await loadPublishedHomeArticles();
    return { ok: true, articles };
  } catch {
    return { ok: false, articles: [] };
  }
}
