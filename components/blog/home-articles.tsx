import Link from "next/link";
import { blogDateLabel, categoryLabel } from "@/lib/blog/content";
import { homeArticlePresentation } from "@/lib/blog/home-articles";
import { loadHomeArticles } from "@/lib/blog/home-articles-load";

export async function HomeArticles() {
  const result = await loadHomeArticles();
  const presentation = homeArticlePresentation(result);
  if (presentation === "unavailable") {
    return (
      <p className="mx-auto max-w-[1160px] px-6 pt-8 text-base text-[#46544C]" role="status">
        Live updates are unavailable.
      </p>
    );
  }
  if (presentation === "quiet") return null;
  const articles = result.ok ? result.articles : [];
  return (
    <section className="mx-auto max-w-[1160px] px-6 pt-12" aria-label="From the Pickuply Blog">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="font-display text-3xl font-semibold tracking-tight">From the Pickuply Blog</h2>
        <Link href="/blog" className="inline-flex min-h-12 items-center font-semibold text-[#17573E]">
          View all articles
        </Link>
      </div>
      <ul className="mt-5 grid gap-4 sm:grid-cols-3">
        {articles.map((article) => (
          <li key={article.slug} className="rounded-[22px] border border-[#E4DED2] bg-[#FFFDF8] p-5">
            <p className="text-sm font-semibold text-[#17573E]">{categoryLabel(article.category)}</p>
            <h3 className="mt-2 text-xl font-semibold">
              <Link href={`/blog/${article.slug}`} className="hover:underline">
                {article.title}
              </Link>
            </h3>
            {article.excerpt ? <p className="mt-2 text-base text-[#46544C]">{article.excerpt}</p> : null}
            {blogDateLabel(article.published_at) ? (
              <p className="mt-3 text-sm text-[#46544C]">{blogDateLabel(article.published_at)}</p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
