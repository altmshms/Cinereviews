// Netlify Function: secure TMDB proxy for CineReviews.
exports.handler = async function(event) {
  const key = process.env.TMDB_API_KEY;
  const json = (statusCode, body) => ({
    statusCode,
    headers: { "content-type": "application/json", "cache-control": "public, max-age=900" },
    body: JSON.stringify(body)
  });
  if (!key) return json(500, { error: "TMDB_API_KEY is missing in Netlify environment variables." });

  const p = event.queryStringParameters || {};
  const imdbId = String(p.imdb_id || "");
  const kind = p.type === "series" ? "tv" : "movie";
  const title = String(p.title || "").trim();
  const year = String(p.year || "").slice(0, 4);
  const region = /^[A-Z]{2}$/.test(String(p.region || "IN")) ? String(p.region || "IN") : "IN";

  const isV4 = key.split(".").length === 3;
  const headers = { accept: "application/json" };
  const auth = isV4 ? "" : "&api_key=" + encodeURIComponent(key);
  if (isV4) headers.Authorization = "Bearer " + key;
  const base = "https://api.themoviedb.org/3";

  try {
    let match = null;
    if (/^tt[0-9]{5,12}$/.test(imdbId)) {
      const fr = await fetch(base + "/find/" + encodeURIComponent(imdbId) + "?external_source=imdb_id" + auth, { headers });
      if (fr.ok) {
        const f = await fr.json();
        match = kind === "tv" ? (f.tv_results || [])[0] : (f.movie_results || [])[0];
      }
    }
    // Fallback: search by title/year if the catalog ID is not a valid IMDb ID or has no TMDB match.
    if (!match && title) {
      const sp = new URLSearchParams({ query: title, include_adult: "false" });
      if (year) sp.set(kind === "tv" ? "first_air_date_year" : "year", year);
      const sr = await fetch(base + "/" + (kind === "tv" ? "search/tv" : "search/movie") + "?" + sp.toString() + auth, { headers });
      if (sr.ok) {
        const results = await sr.json();
        match = (results.results || [])[0] || null;
      }
    }
    if (!match) return json(200, { details: null, providers: [], message: "No TMDB match found for this title." });

    const detailUrl = base + "/" + kind + "/" + match.id + "?append_to_response=videos,watch/providers" + auth;
    const dr = await fetch(detailUrl, { headers });
    if (!dr.ok) throw new Error("TMDB details returned HTTP " + dr.status);
    const details = await dr.json();
    const providers = (details["watch/providers"] && details["watch/providers"].results &&
      details["watch/providers"].results[region]) || {};
    return json(200, { details, providers, matched_title: match.title || match.name || title });
  } catch (e) {
    return json(502, { error: "TMDB request failed", detail: String(e.message || e) });
  }
};
