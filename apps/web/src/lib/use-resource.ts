"use client";

import { useEffect, useState } from "react";
import { browserApi } from "./http";

type Resource<T> = { data: T | null; error: string; loading: boolean };
const pending = { data: null, error: "", loading: true } as const;

export function useResource<T>(path: string | null, revision: number) {
  const [state, setState] = useState<{ path: string; revision: number; result: Resource<T> } | null>(null);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const publish = (result: Resource<T>) => {
      if (!controller.signal.aborted) setState({ path, revision, result });
    };
    void browserApi<T>(path, { signal: controller.signal }).then(
      (data) => publish({ data, error: "", loading: false }),
      (error: unknown) => publish({ data: null, error: error instanceof Error ? error.message : "Unable to load this data. Try again.", loading: false }),
    );
    return () => controller.abort();
  }, [path, revision]);
  if (state?.path !== path) return pending;
  if (state.revision === revision) return state.result;
  return { ...pending, data: state.result.data };
}
