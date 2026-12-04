import { useCallback, useEffect, useState } from "react";

import { loadBundle, reloadBundle, type PolarisBundle } from "@/lib/dataset";
import { logError, logFlow } from "@/lib/logger";

export interface PolarisData {
  bundle: PolarisBundle | null;
  loadError: string | null;
  refreshing: boolean;
  /** The only path that re-reads the dataset. Explicitly user-initiated. */
  refresh: () => void;
}

/**
 * Owns the load-once dataset lifecycle.
 *
 * The scored dataset never changes on its own, so it is fetched exactly once
 * per session and memoised in `lib/dataset`. Nothing here polls or revalidates
 * — `refresh()` is wired to the header button and is the sole way to re-read.
 */
export function usePolarisData(): PolarisData {
  const [bundle, setBundle] = useState<PolarisBundle | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    let alive = true;
    loadBundle()
      .then((b) => {
        if (!alive) return;
        logFlow(
          "session",
          `Dataset ready: ${b.dataset.sites.length} scored sites, ` +
            `${b.barangays.length} barangays`,
        );
        setBundle(b);
      })
      .catch((err: Error) => {
        if (!alive) return;
        logError("session", `Dataset load failed: ${err.message}`);
        setLoadError(err.message);
      });
    return () => {
      alive = false;
    };
  }, []);

  const refresh = useCallback(() => {
    logFlow("session", "Refresh requested");
    setRefreshing(true);
    setLoadError(null);
    reloadBundle()
      .then((b) => {
        logFlow(
          "session",
          `Refresh complete: ${b.dataset.sites.length} scored sites`,
        );
        setBundle(b);
      })
      .catch((err: Error) => {
        logError("session", `Refresh failed: ${err.message}`);
        setLoadError(err.message);
      })
      .finally(() => setRefreshing(false));
  }, []);

  return { bundle, loadError, refreshing, refresh };
}
