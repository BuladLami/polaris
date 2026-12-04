import type { FeatureCollection } from "geojson";

import { indexFacilities, type FacilityCollection } from "@/lib/facilities";
import { isInsideGeometry } from "@/lib/geo";
import { logFlow, logWarn } from "@/lib/logger";
import { RETIRED_CLASS_LABELS } from "@/lib/suitability";
import type { PolarisDataset, SuitabilityClass } from "@/types/polaris";

/**
 * Static, load-once data access.
 *
 * The application is a pure presentation layer: no inference runs in the
 * browser, and the scored dataset never changes on its own. So everything is
 * fetched exactly once, memoised at module scope, and re-read only when the
 * user explicitly asks for it via the Refresh control (`reload()`).
 */

export interface PolarisBundle {
  dataset: PolarisDataset;
  boundary: FeatureCollection | null;
  coastline: FeatureCollection | null;
  /**
   * Existing health facilities, clipped to the district boundary for display.
   * Not the full referent for `facility_distance_m` — that was measured against
   * the pipeline's unclipped set, which extends past Talomo. Each feature is
   * stamped with `fid` and `has_details` (see `indexFacilities`).
   */
  facilities: FacilityCollection | null;
  /**
   * One 250 m square per candidate site, carrying only `site_id`; the class
   * colour is joined from `dataset.sites` at render time. Null when the file
   * is missing, in which case the map falls back to dots.
   */
  tiles: FeatureCollection | null;
  /** Barangay names that actually contain at least one scored site. */
  barangays: BarangayEntry[];
  loadedAt: Date;
}

export interface BarangayEntry {
  name: string;
  latitude: number;
  longitude: number;
  siteCount: number;
}

const DATA_BASE = `${import.meta.env.BASE_URL}data`;

let inflight: Promise<PolarisBundle> | null = null;

async function getJson<T>(path: string, cacheBust: string): Promise<T> {
  const res = await fetch(`${DATA_BASE}/${path}${cacheBust}`, {
    cache: cacheBust ? "reload" : "default",
  });
  if (!res.ok) {
    throw new Error(`Failed to load ${path} (HTTP ${res.status})`);
  }
  // A host with an SPA fallback answers a missing file with index.html and
  // HTTP 200. Name that case instead of surfacing a raw JSON parse error.
  if (res.headers.get("content-type")?.includes("text/html")) {
    throw new Error(
      `Failed to load ${path} (the server returned a web page, not JSON — the file is probably missing)`,
    );
  }
  return (await res.json()) as T;
}

async function getOptionalJson<T>(
  path: string,
  cacheBust: string,
): Promise<T | null> {
  try {
    return await getJson<T>(path, cacheBust);
  } catch {
    // Boundary/coastline are cartographic garnish — the app is fully usable
    // without them, so a missing file must not block the scored sites.
    logWarn("data", `Optional layer unavailable: ${path}`);
    return null;
  }
}

/**
 * One Project NOAH hazard overlay. Fetched the first time its toggle is
 * switched on rather than with the bundle, because the flood and landslide
 * files are a few megabytes each. Null when the file is missing.
 */
export function loadHazardLayer(file: string): Promise<FeatureCollection | null> {
  return getOptionalJson<FeatureCollection>(file, "");
}

/**
 * Derives the barangay list for the search box from the scored sites
 * themselves, so the dropdown can only ever offer a barangay that actually has
 * results. Each entry's coordinate is the centroid of its sites.
 */
function deriveBarangays(dataset: PolarisDataset): BarangayEntry[] {
  const acc = new Map<string, { lat: number; lon: number; n: number }>();

  for (const site of dataset.sites) {
    const name = site.barangay;
    if (!name) continue;
    const entry = acc.get(name) ?? { lat: 0, lon: 0, n: 0 };
    entry.lat += site.latitude;
    entry.lon += site.longitude;
    entry.n += 1;
    acc.set(name, entry);
  }

  return [...acc.entries()]
    .map(([name, { lat, lon, n }]) => ({
      name,
      latitude: lat / n,
      longitude: lon / n,
      siteCount: n,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Drops facilities that fall outside the district boundary.
 *
 * The training pipeline exports every health facility it pulled from OSM,
 * which reaches across Davao City — the last district run carried 190, of which
 * 141 sat outside Talomo (Cabantian, District B, Brokenshire and the like).
 * Drawn on the map they read as context the study never claimed, and they pull
 * the eye far outside the area the scores actually cover.
 *
 * This filter lives here rather than in the exported JSON on purpose: the data
 * files are overwritten wholesale on every pipeline sync, so a fix applied to
 * `talomo_facilities.json` would be undone by the next `outputs_district` drop.
 *
 * Note this is a *display* filter only. `facility_distance_m` was computed
 * against the full set, and a facility just over the border legitimately serves
 * people near it — so the scores are left exactly as the pipeline produced them.
 */
function facilitiesWithinBoundary(
  facilities: FeatureCollection | null,
  boundary: FeatureCollection | null,
): FeatureCollection | null {
  if (!facilities) return null;

  // Without a boundary there is nothing to test against. Keep the full set
  // rather than silently rendering an empty layer.
  const outline = boundary?.features?.[0]?.geometry;
  if (!outline) return facilities;

  const kept = facilities.features.filter((feature) => {
    if (feature.geometry?.type !== "Point") return false;
    const [lon, lat] = feature.geometry.coordinates;
    return isInsideGeometry(lon, lat, outline);
  });

  if (kept.length === facilities.features.length) return facilities;

  logFlow("data", "Facilities clipped to the district boundary", {
    shown: kept.length,
    total: facilities.features.length,
    dropped_outside_talomo: facilities.features.length - kept.length,
  });

  return { ...facilities, features: kept };
}

/**
 * Maps a class label retired by the post-defense revision ("Moderately
 * Suitable") to its current name ("Suitable"), so a pipeline export from
 * before the rename still renders. Only the label string is touched, and an
 * export already using the new labels passes through unchanged.
 */
export function normalizeClassLabels(dataset: PolarisDataset): PolarisDataset {
  const current = (cls: string) =>
    (RETIRED_CLASS_LABELS[cls] ?? cls) as SuitabilityClass;

  const needsMapping =
    dataset.sites.some((s) => s.suitability_class in RETIRED_CLASS_LABELS) ||
    (dataset.top_recommendations ?? []).some(
      (r) => r.suitability_class in RETIRED_CLASS_LABELS,
    );
  if (!needsMapping) return dataset;

  return {
    ...dataset,
    sites: dataset.sites.map((s) => ({
      ...s,
      suitability_class: current(s.suitability_class),
    })),
    top_recommendations: (dataset.top_recommendations ?? []).map((r) => ({
      ...r,
      suitability_class: current(r.suitability_class),
    })),
  };
}

async function fetchBundle(force: boolean): Promise<PolarisBundle> {
  const startedAt = performance.now();
  const cacheBust = force ? `?t=${Date.now()}` : "";

  logFlow("data", force ? "Reloading data bundle" : "Loading data bundle");

  const [raw, boundary, coastline, facilities, tiles] = await Promise.all([
    getJson<PolarisDataset>("candidate_sites.json", cacheBust),
    getOptionalJson<FeatureCollection>("talomo_boundary.json", cacheBust),
    getOptionalJson<FeatureCollection>("talomo_coastline.json", cacheBust),
    getOptionalJson<FeatureCollection>("talomo_facilities.json", cacheBust),
    getOptionalJson<FeatureCollection>("talomo_site_tiles.json", cacheBust),
  ]);

  if (!Array.isArray(raw?.sites)) {
    throw new Error(
      "candidate_sites.json is not in the expected format. Expected an object " +
        "with `metadata`, `top_recommendations` and `sites`. Run " +
        "`npm run data:migrate`, or export a fresh file from the training pipeline.",
    );
  }
  const dataset = normalizeClassLabels(raw);

  const bundle: PolarisBundle = {
    dataset,
    boundary,
    coastline,
    facilities: indexFacilities(facilitiesWithinBoundary(facilities, boundary)),
    tiles,
    barangays: deriveBarangays(dataset),
    loadedAt: new Date(),
  };

  logFlow("data", `Bundle ready in ${Math.round(performance.now() - startedAt)} ms`, {
    sites: bundle.dataset.sites.length,
    barangays: bundle.barangays.length,
    boundary_features: bundle.boundary?.features.length ?? 0,
    facilities: bundle.facilities?.features.length ?? 0,
    tiles: bundle.tiles?.features.length ?? 0,
  });

  return bundle;
}

/** Loads the bundle once; subsequent calls resolve from the module cache. */
export function loadBundle(): Promise<PolarisBundle> {
  inflight ??= fetchBundle(false);
  return inflight;
}

/** Discards the cache and re-reads from the network. User-initiated only. */
export function reloadBundle(): Promise<PolarisBundle> {
  inflight = fetchBundle(true);
  return inflight;
}
