"use client";

import { useSyncExternalStore } from "react";

/** Local calendar key, e.g. 2026-12-14. Stable across renders for the same day. */
export function localDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function subscribe(onChange: () => void) {
  const id = setInterval(onChange, 60_000);
  return () => clearInterval(id);
}

/**
 * Today's date as a long label. Uses useSyncExternalStore so the server
 * snapshot is empty and the client hydrates without a time mismatch.
 */
export function useTodayLabel(): string {
  return useSyncExternalStore(
    subscribe,
    () =>
      new Date().toLocaleDateString([], {
        weekday: "long",
        month: "long",
        day: "numeric",
      }),
    () => "",
  );
}

/** Short label such as "Dec 14", hydration-safe (empty during server render). */
export function useTodayShort(): string {
  return useSyncExternalStore(
    subscribe,
    () => new Date().toLocaleDateString([], { month: "short", day: "numeric" }),
    () => "",
  );
}

/** Today's local calendar key, hydration-safe (empty during server render). */
export function useTodayKey(): string {
  return useSyncExternalStore(subscribe, () => localDateKey(new Date()), () => "");
}
