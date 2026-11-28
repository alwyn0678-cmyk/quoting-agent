import { useEffect, useState } from "react";
import type { DemoIndex, DemoTrace } from "./types";

/** The page reads only its own static files (public/data, written by `npm run demo:data`). */
const url = (path: string) => `${import.meta.env.BASE_URL}data/${path}`;

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(url(path));
  if (!res.ok) throw new Error(`could not load ${path} (${res.status})`);
  return (await res.json()) as T;
}

const traces = new Map<string, Promise<DemoTrace>>();
export function loadTrace(id: string): Promise<DemoTrace> {
  let p = traces.get(id);
  if (!p) {
    p = getJson<DemoTrace>(`traces/${encodeURIComponent(id)}.json`);
    p.catch(() => traces.delete(id));
    traces.set(id, p);
  }
  return p;
}

export type Loaded<T> = { state: "loading" } | { state: "ready"; value: T } | { state: "error"; message: string };

export function useIndex(): Loaded<DemoIndex> {
  const [s, set] = useState<Loaded<DemoIndex>>({ state: "loading" });
  useEffect(() => {
    let live = true;
    getJson<DemoIndex>("index.json").then(
      (value) => live && set({ state: "ready", value }),
      (e: unknown) => live && set({ state: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, []);
  return s;
}

/** One static JSON file under the site's base (not the data directory), e.g. shots/manifest.json. */
export function useAsset<T>(path: string): Loaded<T> {
  const [s, set] = useState<Loaded<T>>({ state: "loading" });
  useEffect(() => {
    let live = true;
    fetch(`${import.meta.env.BASE_URL}${path}`)
      .then((res) => {
        if (!res.ok) throw new Error(`could not load ${path} (${res.status})`);
        return res.json() as Promise<T>;
      })
      .then(
        (value) => live && set({ state: "ready", value }),
        (e: unknown) => live && set({ state: "error", message: e instanceof Error ? e.message : String(e) }),
      );
    return () => {
      live = false;
    };
  }, [path]);
  return s;
}

/** One static JSON file of the data directory, loaded once per path. */
export function useJson<T>(path: string | null): Loaded<T> {
  const [s, set] = useState<Loaded<T>>({ state: "loading" });
  useEffect(() => {
    if (!path) return;
    let live = true;
    set({ state: "loading" });
    getJson<T>(path).then(
      (value) => live && set({ state: "ready", value }),
      (e: unknown) => live && set({ state: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [path]);
  return s;
}

export function useTrace(id: string | null): Loaded<DemoTrace> {
  const [s, set] = useState<Loaded<DemoTrace>>({ state: "loading" });
  useEffect(() => {
    if (!id) return;
    let live = true;
    set({ state: "loading" });
    loadTrace(id).then(
      (value) => live && set({ state: "ready", value }),
      (e: unknown) => live && set({ state: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [id]);
  return s;
}
