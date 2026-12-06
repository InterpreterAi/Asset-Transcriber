import { useCallback, useEffect, useRef, useState } from "react";

type IaHistoryState = {
  ia?: number;
  adminOverlay?: boolean;
};

function readHistoryState(): IaHistoryState {
  if (typeof window === "undefined") return {};
  const state = window.history.state;
  if (state && typeof state === "object") return state as IaHistoryState;
  return {};
}

/**
 * Stamp every history entry so Back can step through in-app screens and still
 * stop at the first page instead of leaving the site.
 */
export function installInAppHistory(): void {
  if (typeof window === "undefined") return;
  const flag = Symbol.for("interpreterai-history");
  const win = window as Window & { [key: symbol]: boolean | undefined };
  if (win[flag]) return;
  win[flag] = true;

  const wrappedPush = window.history.pushState.bind(window.history);
  const wrappedReplace = window.history.replaceState.bind(window.history);

  window.history.pushState = ((state: unknown, title: string, url?: string | URL | null) => {
    const prev = typeof readHistoryState().ia === "number" ? readHistoryState().ia! : 0;
    const base = state && typeof state === "object" ? { ...(state as object) } : {};
    delete (base as IaHistoryState).ia;
    return wrappedPush({ ...base, ia: prev + 1 }, title, url);
  }) as History["pushState"];

  window.history.replaceState = ((state: unknown, title: string, url?: string | URL | null) => {
    const prev = typeof readHistoryState().ia === "number" ? readHistoryState().ia! : 0;
    const base = state && typeof state === "object" ? { ...(state as object) } : {};
    const ia = typeof (base as IaHistoryState).ia === "number" ? (base as IaHistoryState).ia! : prev;
    return wrappedReplace({ ...base, ia }, title, url);
  }) as History["replaceState"];

  if (typeof readHistoryState().ia !== "number") {
    wrappedReplace({ ...readHistoryState(), ia: 0 }, "");
  }
}

if (typeof window !== "undefined") {
  installInAppHistory();
}

/** Go to the previous in-app screen, or to `fallback` when this tab was opened directly. */
export function goBackOr(fallback: string, navigate: (to: string) => void): void {
  const ia = readHistoryState().ia ?? 0;
  if (ia > 0) {
    window.history.back();
    return;
  }
  navigate(fallback);
}

export function readUrlSearchParam(name: string): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get(name);
}

function pathWithSearch(params: URLSearchParams): string {
  const q = params.toString();
  return `${window.location.pathname}${q ? `?${q}` : ""}${window.location.hash}`;
}

export function replaceUrlSearchParams(mutate: (params: URLSearchParams) => void): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  mutate(params);
  window.history.replaceState(readHistoryState(), "", pathWithSearch(params));
}

function pushUrlSearchParams(mutate: (params: URLSearchParams) => void): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  mutate(params);
  window.history.pushState({}, "", pathWithSearch(params));
}

export function parseEnumUrlParam<T extends string>(
  name: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const raw = readUrlSearchParam(name)?.trim().toLowerCase();
  if (!raw) return fallback;
  const hit = allowed.find((v) => v.toLowerCase() === raw);
  return hit ?? fallback;
}

export function setEnumUrlParam(name: string, value: string | null): void {
  replaceUrlSearchParams((params) => {
    if (value) params.set(name, value);
    else params.delete(name);
  });
}

/**
 * Close a side panel. Browser Back does the same thing: it returns to the
 * previous panel, or to the call when this panel was opened from there.
 */
export function closeQueryPanel(param: string, reset: () => void): void {
  const current = readUrlSearchParam(param);
  const ia = readHistoryState().ia ?? 0;
  if (current && ia > 0) {
    window.history.back();
    return;
  }
  reset();
}

/** Keeps sidebar/tab choice in the URL so F5 and the browser Back button stay in sync. */
export function useUrlEnumState<T extends string>(
  param: string,
  allowed: readonly T[],
  defaultValue: T,
): [T, (next: T) => void] {
  const allowedRef = useRef(allowed);
  allowedRef.current = allowed;
  const [value, setValueState] = useState<T>(() =>
    parseEnumUrlParam(param, allowed, defaultValue),
  );
  const valueRef = useRef(value);
  valueRef.current = value;

  useEffect(() => {
    const sync = () => {
      setValueState(parseEnumUrlParam(param, allowedRef.current, defaultValue));
    };
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [param, defaultValue]);

  const setValue = useCallback(
    (next: T) => {
      if (next === valueRef.current) return;
      setValueState(next);
      pushUrlSearchParams((params) => {
        if (next === defaultValue) params.delete(param);
        else params.set(param, next);
      });
    },
    [param, defaultValue],
  );

  return [value, setValue];
}
