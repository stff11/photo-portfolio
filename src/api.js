// Lightweight, public (read-only) data layer.
// Uses plain fetch against Supabase's PostgREST endpoint so visitors never have
// to download supabase-js (~50 KB gzipped). The full client lives in admin.js and is
// only loaded when an admin session exists or the Admin button is pressed.

const SUPABASE_URL = process.env.REACT_APP_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.REACT_APP_SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.error(
    'Missing Environment Variables! Ensure your .env file has REACT_APP_SUPABASE_URL and REACT_APP_SUPABASE_ANON_KEY'
  );
}

const PHOTOS_URL =
  `${SUPABASE_URL}/rest/v1/photos` +
  `?select=*,photo_tags(tags(id,name))&order=created_at.desc`;

const CACHE_KEY = 'photos-cache-v1';

// Normalise a raw row: flatten tags and precompute everything sorting/filtering needs,
// so none of it has to be recomputed on every render.
const processPhoto = (photo) => {
  // Tags that differ only by case/whitespace ("Flower" / "flower") are merged into one.
  // The lower-cased name doubles as the id; display code capitalises it.
  const byKey = new Map();
  for (const pt of photo.photo_tags || []) {
    const key = pt.tags?.name?.trim().toLowerCase();
    if (key && !byKey.has(key)) byKey.set(key, { id: key, name: key });
  }
  const tags = [...byKey.values()];
  const added = new Date(photo.created_at).getTime();
  return {
    ...photo,
    tags,
    _tagNames: tags.map((t) => t.name.toLowerCase()),
    _locationLower: photo.location ? photo.location.toLowerCase() : '',
    _added: added,
    _taken: photo.photo_date ? new Date(photo.photo_date).getTime() : added,
  };
};

export const processPhotos = (rows) => {
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(processPhoto(row));
  }
  return out;
};

const readCache = () => {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const writeCache = (rows) => {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(rows));
  } catch {
    /* storage full / blocked – the cache is optional */
  }
};

// Raw rows from the last visit, so repeat visitors see the gallery immediately
// while fresh data is fetched in the background (stale-while-revalidate).
// Keep the last result so an unchanged refresh returns the *same* array and React can skip re-rendering.
let lastRaw = null;
let lastProcessed = null;

export const getCachedPhotos = () => {
  const rows = readCache();
  if (!Array.isArray(rows)) return null;
  lastRaw = JSON.stringify(rows);
  lastProcessed = processPhotos(rows);
  return lastProcessed;
};

let inflight = null;

// Returns processed photos, or throws. De-duplicates concurrent calls so the request
// started in index.js is reused by the component instead of being sent twice.
export const fetchPhotos = ({ force = false } = {}) => {
  if (inflight && !force) return inflight;
  const request = fetch(PHOTOS_URL, {
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
    },
  })
    .then((res) => {
      if (!res.ok) throw new Error(`Failed to load photos (${res.status})`);
      return res.json();
    })
    .then((rows) => {
      const raw = JSON.stringify(rows);
      if (raw === lastRaw && lastProcessed) return lastProcessed;
      writeCache(rows);
      lastRaw = raw;
      lastProcessed = processPhotos(rows);
      return lastProcessed;
    })
    .finally(() => {
      if (inflight === request) inflight = null;
    });
  inflight = request;
  return request;
};

// Kick the request off as early as possible (called from index.js before React renders).
export const prefetchPhotos = () => {
  fetchPhotos().catch(() => {});
};

// Cheap synchronous check: does this browser hold a Supabase auth session?
// Lets us skip loading the admin chunk entirely for ordinary visitors.
export const hasStoredSession = () => {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) return true;
    }
  } catch {
    /* ignore */
  }
  return false;
};

// Cloudinary URL builders --------------------------------------------------------
// Same transformations as before, but thumbnails now come in several widths so the
// browser can pick the smallest one that looks sharp (srcset).
const THUMB_WIDTHS = [400, 800, 1200];

export const getThumbUrl = (url, width = 800) => {
  if (!url) return '';
  return url.replace('/upload/', `/upload/c_fill,g_auto,w_${width},q_auto:eco,f_auto/`);
};

export const getThumbSrcSet = (url) =>
  url ? THUMB_WIDTHS.map((w) => `${getThumbUrl(url, w)} ${w}w`).join(', ') : undefined;

// Full-screen lightbox image: high quality but compressed.
export const getFullUrl = (url) => {
  if (!url) return '';
  return url.replace('/upload/', '/upload/c_limit,w_1600,h_1600,q_auto:eco,f_auto/');
};
