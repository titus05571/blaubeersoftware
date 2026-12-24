const cacheByEngine = new Map<string, Map<string, Promise<unknown>>>();

export function getCachedEngineResource<T>(engineUrl: string, key: string, load: () => Promise<T>): Promise<T> {
  let cache = cacheByEngine.get(engineUrl);
  if (!cache) {
    cache = new Map();
    cacheByEngine.set(engineUrl, cache);
  }

  const cached = cache.get(key);
  if (cached) return cached as Promise<T>;

  const request = load().catch((error: unknown) => {
    cache?.delete(key);
    throw error;
  });
  cache.set(key, request);
  return request;
}

export function clearEngineResourceCache(engineUrl: string): void {
  cacheByEngine.delete(engineUrl);
}
