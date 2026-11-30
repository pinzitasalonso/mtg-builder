"use client";

// The Game Changer list in the browser: asked for once a page, shared by
// the deck's header, its tiles and the Stats pane.

import { useEffect, useState } from "react";

let loading: Promise<Set<string>> | null = null;

/** The names, as the server's keys (lowercased). An empty set when the
    lookup failed: nothing is then marked, and no bracket is worked out. */
export function loadGameChangers(): Promise<Set<string>> {
  loading ??= fetch("/api/gamechangers")
    .then((r) => (r.ok ? r.json() : { names: [] }))
    .then((b) => new Set<string>(Array.isArray(b?.names) ? b.names : []))
    .catch(() => {
      // Let the next page view try again.
      loading = null;
      return new Set<string>();
    });
  return loading;
}

/** Null while it loads. `on` false asks for nothing (a deck that isn't Commander). */
export function useGameChangers(on = true): Set<string> | null {
  const [names, setNames] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void loadGameChangers().then((s) => live && setNames(s));
    return () => {
      live = false;
    };
  }, [on]);
  return on ? names : null;
}
