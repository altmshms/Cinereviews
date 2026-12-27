// Year-wise latest movie and TV catalog from TMDB Discover API.
exports.handler = async function(event) {
  const key = process.env.TMDB_API_KEY;
  const json = (statusCode, body) => ({ statusCode, headers: {
    "content-type":"application/json", "cache-control":"public, max-age=1800"
  }, body: JSON.stringify(body) });
  if (!key) return json(500,{error:"TMDB_API_KEY is not configured."});

  const movieGenres = {28:"Action",12:"Adventure",16:"Animation",35:"Comedy",80:"Crime",99:"Documentary",18:"Drama",10751:"Family",14:"Fantasy",36:"History",27:"Horror",10402:"Music",9648:"Mystery",10749:"Romance",878:"Science Fiction",10770:"TV Movie",53:"Thriller",10752:"War",37:"Western"};
  const tvGenres = {10759:"Action & Adventure",16:"Animation",35:"Comedy",80:"Crime",99:"Documentary",18:"Drama",10751:"Family",10762:"Kids",9648:"Mystery",10763:"News",10764:"Reality",10765:"Sci-Fi & Fantasy",10766:"Soap",10767:"Talk",10768:"War & Politics",37:"Western"};
  const p=event.queryStringParameters||{};
  const type=p.type==="series"?"tv":"movie";
  const now=new Date();
  const current=now.getFullYear();
  const year=Math.max(1900,Math.min(current+2,parseInt(p.year||current,10)||current));
  const isV4=key.split(".").length===3;
  const headers={accept:"application/json"};
  const auth=isV4?"":"&api_key="+encodeURIComponent(key);
  if(isV4)headers.Authorization="Bearer "+key;
  const endpoint=type==="tv"?"discover/tv":"discover/movie";
  const dateField=type==="tv"?"first_air_date":"primary_release_date";
  const params=new URLSearchParams({
    include_adult:"false",language:"en-US",sort_by:type==="tv"?"first_air_date.desc":"primary_release_date.desc",
    "vote_count.gte":"5",page:"1",
    [dateField+".gte"]:year+"-01-01",
    [dateField+".lte"]:year+"-12-31"
  });
  try{
    const res=await fetch("https://api.themoviedb.org/3/"+endpoint+"?"+params.toString()+auth,{headers});
    if(!res.ok)throw new Error("TMDB Discover returned HTTP "+res.status);
    const data=await res.json();
    const results=(data.results||[]).map(x=>({
      id:"tmdb-"+x.id,
      title:x.title||x.name,
      name:x.name||x.title,
      overview:x.overview||"",
      genres:(x.genre_ids||[]).map(id=>(type==="tv"?tvGenres:movieGenres)[id]).filter(Boolean),
      poster_path:x.poster_path||"",
      backdrop_path:x.backdrop_path||"",
      release_date:x.release_date||x.first_air_date||"",
      year:year,
      original_language:x.original_language||"",
      vote_average:x.vote_average||0,
      tmdb_id:x.id
    }));
    return json(200,{year,type: type==="tv"?"series":"movie",total_results:data.total_results||0,results});
  }catch(e){return json(502,{error:"Could not sync latest titles from TMDB.",detail:String(e.message||e)});}
};
