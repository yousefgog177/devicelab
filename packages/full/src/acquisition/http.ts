import { DeviceLabError } from '../errors.js';

/** The subset of `fetch` the resolvers use; tests pass a fake. */
export type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export const defaultFetch: FetchLike = (url, init) => fetch(url, init);

export async function getJson<T>(fetchImpl: FetchLike, url: string, signal?: AbortSignal): Promise<T> {
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchImpl(url, signal ? { signal } : undefined);
  } catch (cause) {
    throw new DeviceLabError('EB_NETWORK', `GET ${url} failed`, { cause });
  }
  if (!res.ok) throw new DeviceLabError('EB_NETWORK', `GET ${url} returned HTTP ${res.status}`);
  return (await res.json()) as T;
}
