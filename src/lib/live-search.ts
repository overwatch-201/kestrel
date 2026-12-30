export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export interface WebSearchOutput {
  query: string;
  provider: "tavily" | "live-web";
  answerSummary?: string;
  results: SearchResultItem[];
  searchedAt: string;
}

export interface ReadWebpageOutput {
  url: string;
  title: string;
  excerpt: string;
  wordCount: number;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/\s+/g, " ")
    .trim();
}

function stripHtmlTags(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<iframe[\s\S]*?<\/iframe>/gi, " ")
      .replace(/<aside[\s\S]*?<\/aside>/gi, " ")
      .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
      .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
      .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  );
}

function extractHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "web";
  }
}

/**
 * Strips search operators (`site:...`, quotes, excessive length) for APIs like HN & GitHub
 * that perform strict token matching.
 */
function normalizeSearchKeywords(rawQuery: string): string {
  const cleaned = rawQuery
    .replace(/\bsite:\S+/gi, " ")
    .replace(/["“”'‘’()]/g, " ")
    .replace(/\b(week of|notable|what matters)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || rawQuery.trim();
}

async function searchWithTavily(
  query: string,
  apiKey: string,
  maxResults: number
): Promise<WebSearchOutput> {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      search_depth: "basic",
      include_answer: true,
      max_results: maxResults,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    throw new Error(`Tavily search HTTP ${res.status}`);
  }

  const data = (await res.json()) as {
    answer?: string;
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };

  const results: SearchResultItem[] = (data.results ?? [])
    .filter((r) => Boolean(r.url && r.title))
    .slice(0, maxResults)
    .map((r) => ({
      title: (r.title ?? "").trim(),
      url: r.url!,
      snippet: (r.content ?? "").slice(0, 360).trim(),
      source: extractHostname(r.url!),
    }));

  return {
    query,
    provider: "tavily",
    answerSummary: data.answer,
    results,
    searchedAt: new Date().toISOString(),
  };
}

/**
 * Official Google News RSS feed — fast, zero-key, returns real publishers & publication dates.
 */
async function searchGoogleNewsRss(
  query: string,
  limit = 4
): Promise<SearchResultItem[]> {
  try {
    const clean = normalizeSearchKeywords(query);
    const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(
      clean
    )}&hl=en-US&gl=US&ceid=US:en`;

    const res = await fetch(rssUrl, {
      headers: {
        Accept: "application/rss+xml, application/xml, text/xml",
      },
      signal: AbortSignal.timeout(6_500),
    });

    if (!res.ok) return [];
    const xml = await res.text();

    const items: SearchResultItem[] = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
    let match: RegExpExecArray | null;

    while ((match = itemRegex.exec(xml)) !== null && items.length < limit) {
      const block = match[1];
      const titleRaw = /<title>([\s\S]*?)<\/title>/i.exec(block)?.[1] ?? "";
      const linkRaw = /<link>([\s\S]*?)<\/link>/i.exec(block)?.[1] ?? "";
      const pubDateRaw =
        /<pubDate>([\s\S]*?)<\/pubDate>/i.exec(block)?.[1] ?? "";
      const descRaw =
        /<description>([\s\S]*?)<\/description>/i.exec(block)?.[1] ?? "";
      const sourceTag =
        /<source(?:\s+url="([^"]+)")?[^>]*>([\s\S]*?)<\/source>/i.exec(block);

      const title = stripHtmlTags(titleRaw);
      const link = decodeHtmlEntities(linkRaw);
      const publisherUrl = sourceTag?.[1] ? decodeHtmlEntities(sourceTag[1]) : "";
      const publisherName = sourceTag?.[2]
        ? stripHtmlTags(sourceTag[2])
        : "";
      const sourceDomain = publisherUrl
        ? extractHostname(publisherUrl)
        : publisherName || extractHostname(link);

      const descText = stripHtmlTags(descRaw);
      const pubShort = pubDateRaw
        ? pubDateRaw.replace(/\s+\d{2}:\d{2}:\d{2}.*$/, "").trim()
        : "";

      if (title && link.startsWith("http")) {
        items.push({
          title,
          url: publisherUrl && descText.length < 20 ? link : link,
          snippet: [
            publisherName ? `${publisherName}` : null,
            pubShort || null,
            descText && descText !== title ? descText.slice(0, 260) : null,
          ]
            .filter(Boolean)
            .join(" · "),
          source: sourceDomain,
        });
      }
    }

    return items;
  } catch {
    return [];
  }
}

/**
 * Official Hacker News Algolia Search API — zero-key, CORS-enabled, great for tech & AI discussions.
 */
async function searchHackerNews(
  query: string,
  limit = 3
): Promise<SearchResultItem[]> {
  try {
    const clean = normalizeSearchKeywords(query)
      .split(/\s+/)
      .filter((w) => !/^\d{4}$/.test(w))
      .slice(0, 5)
      .join(" ");

    const params = new URLSearchParams({
      query: clean || query,
      tags: "story",
      hitsPerPage: String(limit),
    });

    const res = await fetch(
      `https://hn.algolia.com/api/v1/search?${params.toString()}`,
      { signal: AbortSignal.timeout(5_500) }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      hits?: Array<{
        title?: string;
        url?: string;
        objectID?: string;
        created_at?: string;
        points?: number;
        num_comments?: number;
      }>;
    };

    return (data.hits ?? [])
      .filter((h) => Boolean(h.title))
      .slice(0, limit)
      .map((hit) => {
        const url =
          hit.url || `https://news.ycombinator.com/item?id=${hit.objectID}`;
        const dateLabel = hit.created_at ? hit.created_at.slice(0, 10) : "";
        return {
          title: hit.title!,
          url,
          snippet: [
            dateLabel ? `Published ${dateLabel}` : null,
            hit.points ? `${hit.points} pts` : null,
            hit.num_comments ? `${hit.num_comments} comments on HN` : null,
          ]
            .filter(Boolean)
            .join(" · "),
          source: extractHostname(url),
        };
      });
  } catch {
    return [];
  }
}

/**
 * Official GitHub Public Repositories Search API — zero-key, great for open-source projects & releases.
 */
async function searchGitHubRepos(
  query: string,
  limit = 2
): Promise<SearchResultItem[]> {
  try {
    const clean = normalizeSearchKeywords(query)
      .split(/\s+/)
      .filter((w) => !/^\d{4}$/.test(w) && w.length > 1)
      .slice(0, 5)
      .join(" ");
    if (!clean) return [];

    const params = new URLSearchParams({
      q: clean,
      sort: "updated",
      order: "desc",
      per_page: String(limit),
    });

    const res = await fetch(
      `https://api.github.com/search/repositories?${params.toString()}`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "KestrelPersonalChat/1.0",
        },
        signal: AbortSignal.timeout(5_500),
      }
    );
    if (!res.ok) return [];

    const data = (await res.json()) as {
      items?: Array<{
        full_name: string;
        html_url: string;
        description?: string | null;
        stargazers_count?: number;
        pushed_at?: string;
        language?: string | null;
      }>;
    };

    return (data.items ?? []).slice(0, limit).map((repo) => ({
      title: `${repo.full_name} (GitHub)`,
      url: repo.html_url,
      snippet: [
        repo.description ? repo.description.slice(0, 220) : null,
        typeof repo.stargazers_count === "number"
          ? `★ ${repo.stargazers_count.toLocaleString()}`
          : null,
        repo.language || null,
        repo.pushed_at ? `Updated ${repo.pushed_at.slice(0, 10)}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
      source: "github.com",
    }));
  } catch {
    return [];
  }
}

/**
 * Official Wikipedia Search API — capped to 1–2 items for factual background without drowning out live news.
 */
async function searchWikipedia(
  query: string,
  limit = 2
): Promise<SearchResultItem[]> {
  try {
    const clean = normalizeSearchKeywords(query);
    const params = new URLSearchParams({
      action: "query",
      list: "search",
      srsearch: clean,
      srlimit: String(limit),
      utf8: "1",
      format: "json",
      origin: "*",
    });
    const res = await fetch(
      `https://en.wikipedia.org/w/api.php?${params.toString()}`,
      { signal: AbortSignal.timeout(5_500) }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      query?: {
        search?: Array<{ title: string; snippet: string }>;
      };
    };

    return (data.query?.search ?? []).slice(0, limit).map((item) => {
      const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(
        item.title.replace(/ /g, "_")
      )}`;
      return {
        title: `${item.title} — Wikipedia`,
        url,
        snippet: stripHtmlTags(item.snippet),
        source: "en.wikipedia.org",
      };
    });
  } catch {
    return [];
  }
}

export async function executeLiveWebSearch(
  query: string,
  options?: { tavilyApiKey?: string; maxResults?: number }
): Promise<WebSearchOutput> {
  const maxResults = Math.min(Math.max(options?.maxResults ?? 6, 1), 10);

  if (options?.tavilyApiKey) {
    try {
      return await searchWithTavily(query, options.tavilyApiKey, maxResults);
    } catch {
      // Gracefully fall back to built-in zero-key live search
    }
  }

  const [newsResults, hnResults, ghResults, wikiResults] = await Promise.all([
    searchGoogleNewsRss(query, 4),
    searchHackerNews(query, 3),
    searchGitHubRepos(query, 2),
    searchWikipedia(query, 1),
  ]);

  const seen = new Set<string>();
  const combined: SearchResultItem[] = [];

  for (const item of [
    ...newsResults,
    ...hnResults,
    ...ghResults,
    ...wikiResults,
  ]) {
    const key = item.url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(item);
    if (combined.length >= maxResults) break;
  }

  return {
    query,
    provider: "live-web",
    results: combined,
    searchedAt: new Date().toISOString(),
  };
}

export async function readWebpageContent(
  url: string
): Promise<ReadWebpageOutput> {
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return {
        url,
        title: "Unsupported URL scheme",
        excerpt: "Only http and https URLs can be read.",
        wordCount: 0,
      };
    }

    const res = await fetch(parsed.toString(), {
      headers: {
        Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      },
      signal: AbortSignal.timeout(8_000),
    });

    if (!res.ok) {
      return {
        url,
        title: extractHostname(url),
        excerpt: `Site returned HTTP ${res.status} when reading full text. Use search result snippets instead.`,
        wordCount: 0,
      };
    }

    const raw = await res.text();
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
    const title = titleMatch
      ? stripHtmlTags(titleMatch[1]).slice(0, 140)
      : extractHostname(url);

    const plainText = stripHtmlTags(raw);
    const words = plainText.split(/\s+/).filter(Boolean);

    return {
      url,
      title,
      excerpt: plainText.slice(0, 4500),
      wordCount: words.length,
    };
  } catch (err) {
    return {
      url,
      title: extractHostname(url),
      excerpt: `Could not fetch full page (${
        err instanceof Error ? err.message : "timeout"
      }). Use search result snippets instead.`,
      wordCount: 0,
    };
  }
}
