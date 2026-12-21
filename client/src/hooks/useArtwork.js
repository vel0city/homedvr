import { useEffect, useState } from 'react';
import { api } from '../api.js';

// Session-level cache so the same title isn't fetched multiple times on one page
const cache = {}; // title → url | null
const inflight = {}; // title → Promise

export function useArtwork(title) {
  const [url, setUrl] = useState(title in cache ? cache[title] : undefined);

  useEffect(() => {
    if (!title) return;
    if (title in cache) {
      setUrl(cache[title]);
      return;
    }
    if (!inflight[title]) {
      inflight[title] = api.getArtwork(title)
        .then(({ url }) => { cache[title] = url ?? null; })
        .catch(() => { cache[title] = null; })
        .finally(() => { delete inflight[title]; });
    }
    inflight[title].then(() => setUrl(cache[title]));
  }, [title]);

  return url ?? null; // undefined while loading collapses to null
}
