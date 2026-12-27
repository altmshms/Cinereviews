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

  const { headers, queryAuth } = tmdbAuth(key);
  const endpoint = type === "tv" ? "discover/tv" : "discover/movie";
  const dateField = type === "tv" ? "first_air_date" : "primary_release_date";
  const params = new URLSearchParams({
    include_adult: "false",
    language: "en-US",
    sort_by: type === "tv" ? "first_air_date.desc" : "primary_release_date.desc",
    "vote_count.gte": "5",
    page: "1",
    [`${dateField}.gte`]: `${year}-01-01`,
    [`${dateField}.lte`]: `${year}-12-31`
  });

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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return json(200, {
        ok: true,
        service: "CineReviews Cloudflare API",
        tmdbConfigured: Boolean(env.TMDB_API_KEY)
      });
    }

    if (url.pathname === "/api/catalog") {
      return catalog(request, env);
    }

    if (url.pathname === "/api/tmdb") {
      return details(request, env);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("CineReviews assets binding is not configured.", { status: 500 });
  }
};
