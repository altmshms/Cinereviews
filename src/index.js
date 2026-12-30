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


async function fetchCatalogLive(env, type, region) {
  const key = env.TMDB_API_KEY;
  if (!key) throw new Error("TMDB_API_KEY is not configured.");
  const { headers, queryAuth } = tmdbAuth(key);
  const base = "https://api.themoviedb.org/3";
  const isTv = type === "tv";
  const popularPath = isTv ? "tv/popular" : "movie/popular";
  const popularUrl = `${base}/${popularPath}?region=${region}&language=en-US&page=1${queryAuth}`;
  const today = new Date();
  const from = new Date(today.getTime() - 60 * 86400000).toISOString().slice(0,10);
  const to = new Date(today.getTime() + 365 * 86400000).toISOString().slice(0,10);
  const dateField = isTv ? "first_air_date" : "primary_release_date";
  const recentParams = new URLSearchParams({
    include_adult:"false", language:"en-US", sort_by:`${dateField}.desc`,
    region, page:"1", [`${dateField}.gte`]:from, [`${dateField}.lte`]:to,
    "vote_count.gte":"1"
  });
  const recentUrl = `${base}/discover/${isTv ? "tv" : "movie"}?${recentParams.toString()}${queryAuth}`;
  const [popular, recent] = await Promise.all([
    tmdbRequest(popularUrl, headers), tmdbRequest(recentUrl, headers)
  ]);
  const genres = isTv ? TV_GENRES : MOVIE_GENRES;
  const map = x => ({
    id:`tmdb-${x.id}`, title:x.title || x.name, name:x.name || x.title,
    overview:x.overview || "", genres:(x.genre_ids || []).map(id=>genres[id]).filter(Boolean),
    poster_path:x.poster_path || "", backdrop_path:x.backdrop_path || "",
    release_date:x.release_date || x.first_air_date || "", year:String(x.release_date || x.first_air_date || "").slice(0,4),
    original_language:x.original_language || "", vote_average:x.vote_average || 0,
    tmdb_id:x.id, popularity:x.popularity || 0
  });
  const merged = [...(popular.results||[]).map(map), ...(recent.results||[]).map(map)];
  const unique = [...new Map(merged.map(x=>[x.tmdb_id,x])).values()];
  unique.sort((a,b)=>(b.popularity||0)-(a.popularity||0));
  const popularIds = new Set((popular.results||[]).map(x=>x.id));
  const recentIds = new Set((recent.results||[]).map(x=>x.id));
  unique.forEach(x=>{x.feed_tags=[...(popularIds.has(x.tmdb_id)?["popular"]:[]),...(recentIds.has(x.tmdb_id)?["latest"]:[])];});
  return {type:isTv?"series":"movie",region,updatedAt:new Date().toISOString(),total_results:unique.length,results:unique.slice(0,60)};
}
async function catalog(request, env) {
  const p = new URL(request.url).searchParams;
  const type = p.get("type") === "series" ? "tv" : "movie";
  const regionInput = String(p.get("region") || "IN").toUpperCase();
  const region = /^[A-Z]{2}$/.test(regionInput) ? regionInput : "IN";
  const key = `live:catalog:${region}:${type}`;
  const force = p.has("refresh");
  if (env.TRAILER_DATA && !force) {
    const cached = await env.TRAILER_DATA.get(key, "json");
    if (cached && cached.results && cached.results.length) return json(200,{...cached,cache:"scheduled"},force?0:300);
  }
  try {
    const data = await fetchCatalogLive(env,type,region);
    if (env.TRAILER_DATA) await env.TRAILER_DATA.put(key,JSON.stringify(data),{expirationTtl:21600});
    return json(200,{...data,cache:"live"},force?0:60);
  } catch(error) {
    if (env.TRAILER_DATA) {
      const stale = await env.TRAILER_DATA.get(key,"json");
      if (stale && stale.results) return json(200,{...stale,cache:"stale",warning:String(error.message||error)},120);
    }
    return json(502,{error:"Could not sync latest and popular titles from TMDB.",detail:String(error.message||error)});
  }
}


async function personDetails(request, env) {
  const key = env.TMDB_API_KEY;
  if (!key) return json(500, { error: "TMDB_API_KEY is not configured." });
  const id = new URL(request.url).searchParams.get("id");
  if (!/^\d+$/.test(String(id || ""))) return json(400, { error: "A valid TMDB person id is required." });
  const { headers, queryAuth } = tmdbAuth(key);
  const base = "https://api.themoviedb.org/3";
  try {
    const [person, credits] = await Promise.all([
      tmdbRequest(`${base}/person/${id}?${queryAuth.replace(/^&/, "")}`, headers),
      tmdbRequest(`${base}/person/${id}/combined_credits?${queryAuth.replace(/^&/, "")}`, headers)
    ]);
    const cast = (credits.cast || []).slice().sort((a,b) => String(b.release_date || b.first_air_date || "").localeCompare(String(a.release_date || a.first_air_date || "")));
    return json(200, { person, credits: { cast } }, 300);
  } catch (error) {
    return json(502, { error: "Could not load actor profile from TMDB.", detail: String(error.message || error) });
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
      `${base}/${kind}/${match.id}?append_to_response=videos,watch/providers,credits${queryAuth}`,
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
  // Entertainment
  { source: "The Indian Express", region: "India", category: "Entertainment", url: "https://indianexpress.com/section/entertainment/feed/" },
  { source: "The Indian Express", region: "India", category: "Bollywood", url: "https://indianexpress.com/section/entertainment/bollywood/feed/" },
  { source: "The Indian Express", region: "India", category: "Hollywood", url: "https://indianexpress.com/section/entertainment/hollywood/feed/" },
  { source: "The Indian Express", region: "India", category: "Tamil Cinema", url: "https://indianexpress.com/section/entertainment/tamil/feed/" },
  { source: "The Indian Express", region: "India", category: "Telugu Cinema", url: "https://indianexpress.com/section/entertainment/telugu/feed/" },
  { source: "The Indian Express", region: "India", category: "Malayalam Cinema", url: "https://indianexpress.com/section/entertainment/malayalam/feed/" },
  { source: "Bollywood Hungama", region: "India", category: "Bollywood", url: "https://www.bollywoodhungama.com/rss/news.xml" },
  { source: "ABP Live", region: "India", category: "Bollywood", url: "https://www.abplive.com/entertainment/bollywood/feed" },
  { source: "Variety", region: "Global", category: "Hollywood", url: "https://variety.com/feed/" },
  { source: "The Hollywood Reporter", region: "Global", category: "Hollywood", url: "https://www.hollywoodreporter.com/feed/" },
  { source: "Deadline", region: "Global", category: "Entertainment", url: "https://deadline.com/feed/" },
  // Finance and business
  { source: "The Economic Times", region: "India", category: "Finance", url: "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms" },
  { source: "Mint", region: "India", category: "Business", url: "https://www.livemint.com/rss/companies" },
  { source: "Business Standard", region: "India", category: "Business", url: "https://www.business-standard.com/rss/latest.rss" },
  { source: "CNBC", region: "Global", category: "Finance", url: "https://www.cnbc.com/id/100003114/device/rss/rss.html" },
  // Politics and general news
  { source: "The Hindu", region: "India", category: "Politics", url: "https://www.thehindu.com/news/national/feeder/default.rss" },
  { source: "The Indian Express", region: "India", category: "Politics", url: "https://indianexpress.com/section/india/feed/" },
  { source: "BBC News", region: "Global", category: "World News", url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
  // Sports, technology, science and lifestyle
  { source: "ESPN", region: "Global", category: "Sports", url: "https://www.espn.com/espn/rss/news" },
  { source: "The Guardian", region: "Global", category: "Sports", url: "https://www.theguardian.com/sport/rss" },
  { source: "The Verge", region: "Global", category: "Technology", url: "https://www.theverge.com/rss/index.xml" },
  { source: "Ars Technica", region: "Global", category: "Science & Technology", url: "https://feeds.arstechnica.com/arstechnica/index" },
  { source: "ScienceDaily", region: "Global", category: "Science", url: "https://www.sciencedaily.com/rss/all.xml" },
  { source: "The Guardian", region: "Global", category: "Lifestyle", url: "https://www.theguardian.com/lifeandstyle/rss" }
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

async function fetchNewsLive(country) {
  const feeds = country === "IN" ? NEWS_FEEDS.filter(f=>f.region==="India"||f.region==="Global") : NEWS_FEEDS.filter(f=>f.region==="Global");
  const responses = await Promise.allSettled(feeds.map(async feed=>{
    const res=await fetch(feed.url,{headers:{"user-agent":"CineReviews/1.0 (RSS reader)","accept":"application/rss+xml, application/xml, text/xml"}});
    if(!res.ok)throw new Error("RSS "+res.status);
    return rssItems(await res.text(),feed);
  }));
  const articles=responses.flatMap(r=>r.status==="fulfilled"?r.value:[]);
  const unique=[...new Map(articles.map(a=>[a.url,a])).values()];
  unique.sort((a,b)=>(Date.parse(b.publishedAt)||0)-(Date.parse(a.publishedAt)||0));
  return {country,updatedAt:new Date().toISOString(),sources:[...new Set(unique.map(a=>a.source))],articles:unique.slice(0,250)};
}
async function cineNews(request,env) {
  const p=new URL(request.url).searchParams;
  const country=(p.get("country")||"IN").toUpperCase();
  const key=`live:news:${country}`;
  const force=p.has("refresh");
  if(env.TRAILER_DATA&&!force){
    const cached=await env.TRAILER_DATA.get(key,"json");
    if(cached&&cached.articles)return json(200,{...cached,cache:"scheduled"},force?0:180);
  }
  try{
    const data=await fetchNewsLive(country);
    if(env.TRAILER_DATA)await env.TRAILER_DATA.put(key,JSON.stringify(data),{expirationTtl:3600});
    return json(200,{...data,cache:"live"},force?0:30);
  }catch(error){
    if(env.TRAILER_DATA){
      const stale=await env.TRAILER_DATA.get(key,"json");
      if(stale&&stale.articles)return json(200,{...stale,cache:"stale",warning:String(error.message||error)},60);
    }
    return json(502,{error:"News feeds are temporarily unavailable.",detail:String(error.message||error)});
  }
}
async function fetchYouTubeTrailers(env, country="IN") {
  const key=env.YOUTUBE_API_KEY;
  if(!key) return {country,updatedAt:new Date().toISOString(),configured:false,results:[]};
  const publishedAfter=new Date(Date.now()-30*86400000).toISOString();
  const params=new URLSearchParams({part:"snippet",q:"official trailer|official teaser",type:"video",order:"date",maxResults:"50",publishedAfter,videoEmbeddable:"true",regionCode:country,key});
  const response=await fetch("https://www.googleapis.com/youtube/v3/search?"+params.toString());
  if(!response.ok)throw new Error("YouTube Data API returned HTTP "+response.status);
  const data=await response.json();
  const results=(data.items||[]).filter(x=>{
    const title=x.snippet&&x.snippet.title||"";
    return /official/i.test(title)&&/(trailer|teaser)/i.test(title)&&x.id&&x.id.videoId;
  }).map(x=>({videoId:x.id.videoId,title:x.snippet.title,channel:x.snippet.channelTitle||"",publishedAt:x.snippet.publishedAt||"",description:(x.snippet.description||"").slice(0,500),image:(x.snippet.thumbnails&&((x.snippet.thumbnails.maxres||{}).url||(x.snippet.thumbnails.high||{}).url||(x.snippet.thumbnails.medium||{}).url))||""}));
  return {country,updatedAt:new Date().toISOString(),configured:true,results};
}
async function cineTrailers(request,env) {
  const p=new URL(request.url).searchParams,country=(p.get("country")||"IN").toUpperCase(),force=p.has("refresh"),key=`live:trailers:${country}`;
  if(env.TRAILER_DATA&&!force){const cached=await env.TRAILER_DATA.get(key,"json");if(cached&&cached.results)return json(200,{...cached,cache:"scheduled"},300);}
  try{const data=await fetchYouTubeTrailers(env,country);if(env.TRAILER_DATA&&data.configured)await env.TRAILER_DATA.put(key,JSON.stringify(data),{expirationTtl:10800});return json(200,{...data,cache:"live"},force?0:60);}
  catch(error){if(env.TRAILER_DATA){const stale=await env.TRAILER_DATA.get(key,"json");if(stale&&stale.results)return json(200,{...stale,cache:"stale",warning:String(error.message||error)},60);}return json(502,{error:"Could not refresh official YouTube trailers.",detail:String(error.message||error)});}
}

export default {
  async scheduled(controller, env, ctx) {
    const cron=controller.cron;
    ctx.waitUntil((async()=>{
      if(cron==="*/15 * * * *") { const d=await fetchNewsLive("IN"); if(env.TRAILER_DATA) await env.TRAILER_DATA.put("live:news:IN",JSON.stringify(d),{expirationTtl:3600}); }
      else if(cron==="0 */3 * * *") { const all=await Promise.all(["movie","tv"].map(type=>fetchCatalogLive(env,type,"IN"))); if(env.TRAILER_DATA) for(const d of all) await env.TRAILER_DATA.put(`live:catalog:IN:${d.type==="series"?"tv":"movie"}`,JSON.stringify(d),{expirationTtl:21600}); }
      else if(cron==="30 */3 * * *") { const d=await fetchYouTubeTrailers(env,"IN"); if(env.TRAILER_DATA&&d.configured) await env.TRAILER_DATA.put("live:trailers:IN",JSON.stringify(d),{expirationTtl:10800}); }
    })());
  },
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return json(200, {
        ok: true,
        service: "CineReviews Cloudflare API",
        tmdbConfigured: Boolean(env.TMDB_API_KEY),
        trailerCountersConfigured: Boolean(env.TRAILER_DATA),
        youtubeConfigured: Boolean(env.YOUTUBE_API_KEY),
        liveFeedsConfigured: Boolean(env.TRAILER_DATA && env.TMDB_API_KEY)
      });
    }
    if (url.pathname === "/api/catalog") return catalog(request, env);
    if (url.pathname === "/api/news") return cineNews(request, env);
    if (url.pathname === "/api/trailers") return cineTrailers(request, env);
    if (url.pathname === "/api/tmdb") return details(request, env);
    if (url.pathname === "/api/person") return personDetails(request, env);
    if (url.pathname === "/api/trailer-reactions") return trailerReactions(request, env);

    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("CineReviews assets binding is not configured.", { status: 500 });
  }
};
