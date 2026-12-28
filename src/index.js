const MOVIE_GENRES = {
  28:"Action",12:"Adventure",16:"Animation",35:"Comedy",80:"Crime",99:"Documentary",
  18:"Drama",10751:"Family",14:"Fantasy",36:"History",27:"Horror",10402:"Music",
  9648:"Mystery",10749:"Romance",878:"Science Fiction",10770:"TV Movie",53:"Thriller",
  10752:"War",37:"Western"
};
const TV_GENRES = {
  10759:"Action & Adventure",16:"Animation",35:"Comedy",80:"Crime",99:"Documentary",
  18:"Drama",10751:"Family",10762:"Kids",9648:"Mystery",10763:"News",10764:"Reality",
  10765:"Sci-Fi & Fantasy",10766:"Soap",10767:"Talk",10768:"War & Politics",37:"Western"
};

function json(status, data, maxAge = 0) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": maxAge ? `public, max-age=${maxAge}` : "no-store"
    }
  });
}

function tmdbAuth(key) {
  const headers = { accept: "application/json" };
  const queryAuth = key.split(".").length === 3 ? "" : `&api_key=${encodeURIComponent(key)}`;
  if (!queryAuth) headers.Authorization = `Bearer ${key}`;
  return { headers, queryAuth };
}

async function tmdbRequest(url, headers) {
  const response = await fetch(url, { headers });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`TMDB returned HTTP ${response.status}${body ? `: ${body.slice(0, 240)}` : ""}`);
  }
  return response.json();
}

async function catalog(request, env) {
  const key = env.TMDB_API_KEY;
  if (!key) return json(500, { error: "TMDB_API_KEY is not configured in Cloudflare Worker Secrets." });

  const p = new URL(request.url).searchParams;
  const type = p.get("type") === "series" ? "tv" : "movie";
  const currentYear = new Date().getFullYear();
  const parsedYear = Number.parseInt(p.get("year") || String(currentYear), 10);
  const year = Math.max(1900, Math.min(currentYear + 2, Number.isFinite(parsedYear) ? parsedYear : currentYear));
  const regionInput = String(p.get("region") || "IN").toUpperCase();
  const region = /^[A-Z]{2}$/.test(regionInput) ? regionInput : "IN";

  const { headers, queryAuth } = tmdbAuth(key);
  const endpoint = type === "tv" ? "discover/tv" : "discover/movie";
  const dateField = type === "tv" ? "first_air_date" : "primary_release_date";
  const params = new URLSearchParams({
    include_adult: "false",
    language: "en-US",
    sort_by: type === "tv" ? "first_air_date.desc" : "primary_release_date.desc",
    "vote_count.gte": "5",
    region,
    page: "1",
    [`${dateField}.gte`]: `${year}-01-01`,
    [`${dateField}.lte`]: `${year}-12-31`
  });

  if (type === "tv") params.set("with_origin_country", region);

  try {
    const data = await tmdbRequest(
      `https://api.themoviedb.org/3/${endpoint}?${params.toString()}${queryAuth}`,
      headers
    );
    const genres = type === "tv" ? TV_GENRES : MOVIE_GENRES;
    const results = (data.results || []).map(x => ({
      id: `tmdb-${x.id}`,
      title: x.title || x.name,
      name: x.name || x.title,
      overview: x.overview || "",
      genres: (x.genre_ids || []).map(id => genres[id]).filter(Boolean),
      poster_path: x.poster_path || "",
      backdrop_path: x.backdrop_path || "",
      release_date: x.release_date || x.first_air_date || "",
      year,
      original_language: x.original_language || "",
      vote_average: x.vote_average || 0,
      tmdb_id: x.id
    }));
    return json(200, {
      year,
      region,
      type: type === "tv" ? "series" : "movie",
      total_results: data.total_results || 0,
      results
    }, 1800);
  } catch (error) {
    return json(502, {
      error: "Could not sync latest titles from TMDB.",
      detail: String(error.message || error)
    });
  }
}

async function details(request, env) {
  const key = env.TMDB_API_KEY;
  if (!key) return json(500, { error: "TMDB_API_KEY is not configured in Cloudflare Worker Secrets." });

  const p = new URL(request.url).searchParams;
  const imdbId = String(p.get("imdb_id") || "");
  const kind = p.get("type") === "series" ? "tv" : "movie";
  const title = String(p.get("title") || "").trim();
  const year = String(p.get("year") || "").slice(0, 4);
  const regionInput = String(p.get("region") || "IN");
  const region = /^[A-Z]{2}$/.test(regionInput) ? regionInput : "IN";
  const { headers, queryAuth } = tmdbAuth(key);
  const base = "https://api.themoviedb.org/3";

  try {
    let match = null;
    if (/^tt[0-9]{5,12}$/.test(imdbId)) {
      const found = await tmdbRequest(
        `${base}/find/${encodeURIComponent(imdbId)}?external_source=imdb_id${queryAuth}`,
        headers
      );
      match = kind === "tv" ? (found.tv_results || [])[0] : (found.movie_results || [])[0];
    }

    if (!match && title) {
      const params = new URLSearchParams({ query: title, include_adult: "false" });
      if (year) params.set(kind === "tv" ? "first_air_date_year" : "year", year);
      const searched = await tmdbRequest(
        `${base}/${kind === "tv" ? "search/tv" : "search/movie"}?${params.toString()}${queryAuth}`,
        headers
      );
      match = (searched.results || [])[0] || null;
    }

    if (!match) {
      return json(200, { details: null, providers: [], message: "No TMDB match found for this title." }, 900);
    }

    const details = await tmdbRequest(
      `${base}/${kind}/${match.id}?append_to_response=videos,watch/providers${queryAuth}`,
      headers
    );
    const providers = (details["watch/providers"] &&
      details["watch/providers"].results &&
      details["watch/providers"].results[region]) || {};
    return json(200, {
      details,
      providers,
      matched_title: match.title || match.name || title
    }, 900);
  } catch (error) {
    return json(502, {
      error: "TMDB request failed",
      detail: String(error.message || error)
    });
  }
}

const cleanKey = value =>
  String(value || "").replace(/[^a-zA-Z0-9:_-]/g, "_").slice(0, 160);

async function trailerTotals(kv, movie, device) {
  const prefix = `reaction:${movie}:`;
  let hype = 0, chill = 0, myReaction = "";
  let cursor;
  do {
    const page = await kv.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
    const values = await Promise.all((page.keys || []).map(async item => ({
      key: item.name,
      value: await kv.get(item.name, "json")
    })));
    for (const item of values) {
      const reaction = item.value && item.value.reaction;
      if (reaction === "hype") hype++;
      if (reaction === "chill") chill++;
      if (device && item.key === prefix + device) myReaction = reaction;
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  const views = Number(await kv.get(`views:${movie}`) || 0);
  return { hype, chill, myReaction, views };
}

async function trailerReactions(request, env) {
  const kv = env.TRAILER_DATA;
  if (!kv) return json(503, {
    error: "Trailer counters are not connected yet. Bind a Workers KV namespace as TRAILER_DATA."
  });

  const url = new URL(request.url);
  if (request.method === "GET") {
    const movie = cleanKey(url.searchParams.get("movie"));
    const device = cleanKey(url.searchParams.get("device"));
    if (!movie) return json(400, { error: "movie is required" });
    return json(200, await trailerTotals(kv, movie, device));
  }

  if (request.method !== "POST") return json(405, { error: "Method not allowed" });
  let body;
  try { body = await request.json(); }
  catch { return json(400, { error: "Invalid JSON body" }); }

  const movie = cleanKey(body.movie);
  const device = cleanKey(body.device);
  if (!movie) return json(400, { error: "movie is required" });

  if (body.action === "view") {
    const viewKey = `views:${movie}`;
    const current = Number(await kv.get(viewKey) || 0);
    const next = current + 1;
    await kv.put(viewKey, String(next));
    const totals = await trailerTotals(kv, movie, device);
    totals.views = next;
    return json(200, totals);
  }

  if (!device) return json(400, { error: "device is required" });
  const reaction = body.reaction === "hype" || body.reaction === "chill" ? body.reaction : "";
  const reactionKey = `reaction:${movie}:${device}`;
  const existing = await kv.get(reactionKey, "json");
  const oldReaction = existing && existing.reaction || "";

  if (reaction) {
    await kv.put(reactionKey, JSON.stringify({ reaction, updatedAt: Date.now() }));
  } else {
    await kv.delete(reactionKey);
  }

  const totals = await trailerTotals(kv, movie, device);
  // KV is eventually consistent; reflect this request immediately in its response.
  if (oldReaction === "hype") totals.hype = Math.max(0, totals.hype - 1);
  if (oldReaction === "chill") totals.chill = Math.max(0, totals.chill - 1);
  if (reaction === "hype") totals.hype++;
  if (reaction === "chill") totals.chill++;
  totals.myReaction = reaction;
  return json(200, totals);
}


const NEWS_FEEDS = [
  { source: "The Indian Express", region: "India", category: "Entertainment", url: "https://indianexpress.com/section/entertainment/feed/" },
  { source: "The Indian Express", region: "India", category: "Bollywood", url: "https://indianexpress.com/section/entertainment/bollywood/feed/" },
  { source: "The Indian Express", region: "India", category: "Hollywood", url: "https://indianexpress.com/section/entertainment/hollywood/feed/" },
  { source: "The Indian Express", region: "India", category: "Tamil Cinema", url: "https://indianexpress.com/section/entertainment/tamil/feed/" },
  { source: "The Indian Express", region: "India", category: "Telugu Cinema", url: "https://indianexpress.com/section/entertainment/telugu/feed/" },
  { source: "The Indian Express", region: "India", category: "Malayalam Cinema", url: "https://indianexpress.com/section/entertainment/malayalam/feed/" },
  { source: "Bollywood Hungama", region: "India", category: "Bollywood", url: "https://www.bollywoodhungama.com/rss/news.xml" },
  { source: "ABP Live", region: "India", category: "Bollywood", url: "https://www.abplive.com/entertainment/bollywood/feed" },
  { source: "Variety", region: "Global", category: "World Entertainment", url: "https://variety.com/feed/" },
  { source: "The Hollywood Reporter", region: "Global", category: "Hollywood", url: "https://www.hollywoodreporter.com/feed/" }
];
function xmlText(value) {
  return String(value || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, " ").trim();
}
function xmlTag(block, tag) {
  const re = new RegExp("<(?:[\\w-]+:)?" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w-]+:)?" + tag + "\\s*>", "i");
  const m = block.match(re); return m ? m[1] : "";
}
function rssItems(xml, feed) {
  const blocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) || xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  return blocks.map(block => {
    const title = xmlText(xmlTag(block, "title"));
    let url = xmlText(xmlTag(block, "link"));
    if (!url) { const m = block.match(/<link[^>]+href=["']([^"']+)/i); url = m ? m[1] : ""; }
    const description = xmlText(xmlTag(block, "description") || xmlTag(block, "summary") || xmlTag(block, "content"));
    const date = xmlText(xmlTag(block, "pubDate") || xmlTag(block, "published") || xmlTag(block, "updated"));
    let image = "";
    const media = block.match(/<(?:media:content|media:thumbnail|enclosure)[^>]+(?:url|href)=["']([^"']+)["']/i);
    const img = block.match(/<img[^>]+src=["']([^"']+)["']/i);
    image = media ? media[1] : (img ? img[1] : "");
    return { title, url, summary: description.slice(0, 650), publishedAt: date, image, source: feed.source, region: feed.region, category: feed.category };
  }).filter(x => x.title && /^https:\/\//i.test(x.url));
}
async function cineNews(request) {
  const p = new URL(request.url).searchParams;
  const country = (p.get("country") || "IN").toUpperCase();
  const feeds = country === "IN" ? NEWS_FEEDS.filter(f => f.region === "India" || f.region === "Global") : NEWS_FEEDS.filter(f => f.region === "Global");
  const responses = await Promise.allSettled(feeds.map(async feed => {
    const res = await fetch(feed.url, { headers: { "user-agent": "CineReviews/1.0 (RSS reader)", "accept": "application/rss+xml, application/xml, text/xml" }, cf: { cacheTtl: 1800, cacheEverything: true } });
    if (!res.ok) throw new Error("RSS " + res.status);
    return rssItems(await res.text(), feed);
  }));
  const articles = responses.flatMap(r => r.status === "fulfilled" ? r.value : []);
  const unique = [...new Map(articles.map(a => [a.url, a])).values()];
  unique.sort((a,b) => (Date.parse(b.publishedAt)||0) - (Date.parse(a.publishedAt)||0));
  return json(200, { country, updatedAt: new Date().toISOString(), sources: [...new Set(unique.map(a => a.source))], articles: unique.slice(0, 70) }, 900);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return json(200, {
        ok: true,
        service: "CineReviews Cloudflare API",
        tmdbConfigured: Boolean(env.TMDB_API_KEY),
        trailerCountersConfigured: Boolean(env.TRAILER_DATA)
      });
    }
    if (url.pathname === "/api/catalog") return catalog(request, env);
    if (url.pathname === "/api/news") return cineNews(request);
    if (url.pathname === "/api/tmdb") return details(request, env);
    if (url.pathname === "/api/trailer-reactions") return trailerReactions(request, env);

    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("CineReviews assets binding is not configured.", { status: 500 });
  }
};
