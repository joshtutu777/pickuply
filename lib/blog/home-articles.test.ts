import assert from "node:assert/strict";
import test from "node:test";
import { homeArticleCacheSeconds, homeArticlePresentation } from "./home-articles";

const article = {
  slug: "local-pickup",
  title: "Local pickup",
  excerpt: null,
  category: "guides",
  published_at: "2026-12-01T00:00:00.000Z",
};

test("published homepage articles stay cached and a failed read is not an empty blog", () => {
  assert.equal(homeArticleCacheSeconds, 10 * 60);
  assert.equal(homeArticlePresentation({ ok: true, articles: [article] }), "articles");
  assert.equal(homeArticlePresentation({ ok: true, articles: [] }), "quiet");
  assert.equal(homeArticlePresentation({ ok: false, articles: [] }), "unavailable");
});
