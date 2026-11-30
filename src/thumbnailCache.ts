/**
 * In-memory LRU cache for thumbnail Image objects.
 * Holding HTMLImageElement references keeps the decoded image bitmaps in the browser's
 * memory cache, eliminating re-fetches and decode latency when swapping thumbnails.
 */

const thumbnailMemoryCache = new Map<string, HTMLImageElement>();
const MAX_CACHE_SIZE = 1200;

/**
 * Preloads and retains a thumbnail HTMLImageElement in memory.
 * If already cached, marks it as recently used and returns it.
 */
export function preloadThumbnail(url: string): HTMLImageElement {
    if (!url) return new Image();

    const cached = thumbnailMemoryCache.get(url);
    if (cached) {
        // Refresh position in Map for LRU eviction
        thumbnailMemoryCache.delete(url);
        thumbnailMemoryCache.set(url, cached);
        return cached;
    }

    if (thumbnailMemoryCache.size >= MAX_CACHE_SIZE) {
        const oldestKey = thumbnailMemoryCache.keys().next().value;
        if (oldestKey) {
            thumbnailMemoryCache.delete(oldestKey);
        }
    }

    const img = new Image();
    img.decoding = "async";
    img.src = url;
    thumbnailMemoryCache.set(url, img);
    return img;
}

/**
 * Preload multiple thumbnail URLs in parallel.
 */
export function preloadThumbnails(urls: string[]): void {
    for (let i = 0; i < urls.length; i++) {
        preloadThumbnail(urls[i]);
    }
}
