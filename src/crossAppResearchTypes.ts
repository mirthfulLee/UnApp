import type {
  GeoBoundingBox,
  WeatherForecastResult,
} from "./servicePluginTypes.ts";
import {
  createPAppRouteHistory,
  normalizePAppRouteHistory,
  type PAppRouteHistory,
} from "./pappRouter.ts";

export type { GeoBoundingBox };

export type ResearchProgressUpdate = {
  id?: string;
  stage: "decompose" | "weather" | "guides" | "maps" | "enrich" | "synthesize";
  kind?: "plan" | "research" | "file" | "tool" | "reasoning" | "action" | "computer_use" | "synthesis";
  status?: "running" | "done" | "waiting_approval" | "takeover" | "paused" | "error";
  label: string;
  labelZh: string;
  detail?: string;
  detailZh?: string;
  chips?: string[];
  chipsZh?: string[];
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  plugins: string[];
};

export type ResearchAnchor = {
  label: string;
  displayName: string;
  lat: number;
  lng: number;
  city?: string;
  geocoder?: string;
  /** Native spatial envelope returned by the geocoder (ArcGIS extent / Nominatim boundingbox / Photon extent). */
  bbox?: GeoBoundingBox;
  /** Generic OSM/ArcGIS spatial hierarchy type (e.g. city, district, university, park, poi) for adaptive fallback bounds. */
  placeType?: string;
};

export type ResearchGuideItem = {
  title: string;
  url: string;
  snippet: string;
  contentExcerpt?: string;
  source: string;
  publishedAt?: string;
  imageUrl?: string;
};

export type CuratedPAppSourceRef = {
  title: string;
  url: string;
  source?: string;
};

export type PAppEnvironment = "indoor" | "outdoor" | "mixed" | "general";
export type PAppViewMode = "cards" | "map" | "shortlist";
export type PAppTravelMode = "driving" | "cycling" | "walking";

export const PAPP_VISUAL_MOTIFS = [
  "dining",
  "architecture",
  "nature",
  "tech",
  "transit",
  "health",
  "culture",
  "commerce",
] as const;
export type PAppVisualMotif = (typeof PAPP_VISUAL_MOTIFS)[number];

export const PAPP_MOOD_PALETTES = [
  "warm-amber",
  "forest-sage",
  "ocean-indigo",
  "coral-rose",
  "clean-slate",
] as const;
export type PAppMoodPalette = (typeof PAPP_MOOD_PALETTES)[number];

export const PAPP_LAYOUT_TOPOLOGIES = [
  "split-explorer",
  "bento-mosaic",
  "comparison-arena",
  "magazine-gallery",
  "journey-timeline",
] as const;
export type PAppLayoutTopology = (typeof PAPP_LAYOUT_TOPOLOGIES)[number];

export const PAPP_COMPONENT_BLOCK_TYPES = [
  "hero-spotlight",
  "visual-card-catalog",
  "spatial-map",
  "comparison-arena",
  "metric-bento",
  "step-timeline",
  "interactive-checklist",
  "accordion-guide",
] as const;
export type PAppComponentBlockType = (typeof PAPP_COMPONENT_BLOCK_TYPES)[number];

export type PAppHeroSpotlightBlock = {
  type: "hero-spotlight";
  id: string;
  title?: string;
  insight: string;
  chips?: Array<{
    label: string;
    value: string;
    tone?: "accent" | "neutral" | "positive";
  }>;
  coverImageUrl?: string;
  visualMotif?: PAppVisualMotif;
};

export type PAppVisualCardCatalogBlock = {
  type: "visual-card-catalog";
  id: string;
  title?: string;
  variant: "bento-featured" | "grid" | "shelf";
  itemIds?: string[];
};

export type PAppSpatialMapBlock = {
  type: "spatial-map";
  id: string;
  title?: string;
  itemIds?: string[];
  defaultZoom?: number;
};

export type PAppComparisonArenaBlock = {
  type: "comparison-arena";
  id: string;
  title?: string;
  itemIds?: string[];
  dimensions: Array<{
    label: string;
    valuesByItemId: Record<string, string>;
  }>;
  verdict?: string;
};

export type PAppMetricBentoBlock = {
  type: "metric-bento";
  id: string;
  title?: string;
  metrics: Array<{
    label: string;
    value: string;
    ratio?: number;
    rangeLabel?: string;
    tone?: "accent" | "positive" | "warning" | "neutral";
  }>;
};

export type PAppStepTimelineBlock = {
  type: "step-timeline";
  id: string;
  title?: string;
  steps: Array<{
    stepLabel: string;
    title: string;
    detail: string;
    linkedItemId?: string;
  }>;
};

export type PAppInteractiveChecklistBlock = {
  type: "interactive-checklist";
  id: string;
  title?: string;
  mode: "checklist" | "filter-toggles" | "calculator";
  items: Array<{
    id: string;
    label: string;
    hint?: string;
    defaultChecked?: boolean;
    weight?: number;
  }>;
};

export type PAppAccordionGuideBlock = {
  type: "accordion-guide";
  id: string;
  title?: string;
  sections: Array<{
    id: string;
    heading: string;
    summary?: string;
    bullets: string[];
    defaultOpen?: boolean;
  }>;
};

export type PAppComponentBlock =
  | PAppHeroSpotlightBlock
  | PAppVisualCardCatalogBlock
  | PAppSpatialMapBlock
  | PAppComparisonArenaBlock
  | PAppMetricBentoBlock
  | PAppStepTimelineBlock
  | PAppInteractiveChecklistBlock
  | PAppAccordionGuideBlock;

export type PAppScenarioPick = {
  scenarioLabel: string;
  entityId: string;
  entityName: string;
  winningMetric: string;
  verdict: string;
};

export type PAppEntitySpec = {
  label: string;
  value: string;
};

export type PAppEntityRating = {
  dimension: string;
  score: number;
  maxScore?: number;
  note?: string;
};

export type PAppComposition = {
  moodPalette: PAppMoodPalette;
  layoutTopology: PAppLayoutTopology;
  blocks: PAppComponentBlock[];
  /** 2-4 scenario winner spotlights enabling interactive scenario-lens filtering/highlighting. */
  scenarioPicks?: PAppScenarioPick[];
};

export type PAppScoreMetric = {
  label: string;
  score: number;
  maxScore?: number;
  valueLabel?: string;
};

export type ResearchVenueRecommendation = {
  id: string;
  /** Complete natural title (canonical field for Interactive PApp cards). */
  title?: string;
  /** Mirrored title for backwards compatibility with legacy consumers. */
  name: string;
  /** Clean venue/landmark name in target city for accurate post-curation geocoding. */
  placeQuery?: string;
  addressHint?: string;
  category: string;
  /** Primary card micro-copy: strictly 1 concise sentence (<= 36 zh chars preferred). */
  summary?: string;
  /** 2-3 crisp badge pills (2-12 chars each). */
  tags?: string[];
  /** Short 1-phrase requirement/weather fit badge. */
  contextFit?: string;
  /** Secondary detail bullet points (displayed ONLY in Detail Drawer on click). */
  detailHighlights?: string[];
  bestTime?: string;
  tips?: string;
  sources?: CuratedPAppSourceRef[];
  /** Legacy highlights string (kept concise & sanitized). */
  highlights: string;
  /** Signed same-origin `/api/media/image?u=...&sig=...` or verified image URL. */
  imageUrl?: string;
  /** Semantic fallback visual motif when no verified image is available. */
  visualMotif?: PAppVisualMotif;
  /** Optional quantitative score metrics for comparison/bento cards. */
  scoreMetrics?: PAppScoreMetric[];
  /** 2-4 crisp quantitative key-value spec pills (e.g. Price, Weight, Battery, Stars, Duration). */
  specs?: PAppEntitySpec[];
  /** 3-5 domain-appropriate scored dimensions (e.g. 0-10 or 1-5) for visual rating bars. */
  ratings?: PAppEntityRating[];
  /** Short positioning badge (e.g. "Best for 8h Coding", "Quiet Forest Cafe"). */
  bestFor?: string;
  /** 2-3 crisp distinct strengths (<= 60 chars each). */
  pros?: string[];
  /** 1-2 honest caveats / trade-offs (<= 60 chars each). */
  tradeoffs?: string[];
  lat?: number;
  lng?: number;
  address?: string;
  distanceKm?: number;
  directionZh?: string;
  directionEn?: string;
  proximityLabelZh?: string;
  proximityLabelEn?: string;
  weatherFitZh?: string;
  weatherFitEn?: string;
  environment?: PAppEnvironment;
  indoorOutdoor?: "indoor" | "outdoor" | "mixed";
  sourceTitle?: string;
  sourceUrl?: string;
};

export type ResearchSourceAttribution = {
  pluginId: string;
  label: string;
  labelZh: string;
  status: "ok" | "partial" | "skipped";
  itemCount?: number;
};

export type PAppInteractionState = {
  sortBy: string;
  viewMode: PAppViewMode;
  shortlistedIds: string[];
  activeDetailItemId: string | null;
  activeRoute: { itemId: string; mode: PAppTravelMode } | null;
  routeHistory?: PAppRouteHistory;
  activeScenarioLabel?: string | null;
  activeScenarioItemId?: string | null;
  lastPaActionSummary?: string;
  lastPaActionAt?: string;
};

export type CrossAppPrefetchedData = {
  version: 1;
  query: string;
  queriedAt: string;
  /** Crisp PApp headline curated by the active Agent. */
  headline?: string;
  /** True when items were semantically curated by an LLM Agent. */
  curatedByLlm?: boolean;
  suggestedViewMode?: PAppViewMode;
  suggestedSortBy?: string;
  targetDateLabelZh?: string;
  targetDateLabelEn?: string;
  anchor?: ResearchAnchor;
  weather?: WeatherForecastResult;
  recommendations: ResearchVenueRecommendation[];
  guides: ResearchGuideItem[];
  sources: ResearchSourceAttribution[];
  takeawayZh?: string;
  takeawayEn?: string;
  extraNotes?: string[];
  /** Live interactive state synced between User and PA. */
  interactionState?: PAppInteractionState;
  /** Composable component blocks + layout topology + mood palette blueprint (R63). */
  composition?: PAppComposition;
  /** Top-level mirror of composition.scenarioPicks for convenient consumption by interactive views. */
  scenarioPicks?: PAppScenarioPick[];
  /** Non-blocking proactive PA follow-up questions attached to this PApp. */
  paQuestions?: import("./paQuestions.ts").PAQuestion[];
  /** Warm 1-sentence companion note for open-ended exploration when paQuestions is empty (R62). */
  paNote?: string;
};

export const RESEARCH_BUNDLE_DATASET_ID = "research:bundle" as const;

export const SUPPORTED_PAPP_ACTIONS = [
  "set_sort",
  "set_view_mode",
  "update_shortlist",
  "open_detail",
  "close_detail",
  "plan_route",
  "open_compare",
  "navigate_route",
  "go_back",
  "go_forward",
  "upsert_items",
  "remove_items",
  "update_banner",
] as const;

export function defaultPAppInteractionState(
  research?: CrossAppPrefetchedData,
  prefs?: { viewMode?: PAppViewMode; sortBy?: string },
): PAppInteractionState {
  const existing = research?.interactionState;
  const hasCoords = Boolean(
    research?.recommendations.some(
      (r) => typeof r.lat === "number" && typeof r.lng === "number",
    ),
  );
  const rawView =
    existing?.viewMode ?? prefs?.viewMode ?? research?.suggestedViewMode ?? "cards";
  const viewMode: PAppViewMode = rawView === "map" && !hasCoords ? "cards" : rawView;
  const hasDist = Boolean(
    research?.recommendations.some((r) => typeof r.distanceKm === "number"),
  );
  const rawSort =
    existing?.sortBy ?? prefs?.sortBy ?? research?.suggestedSortBy ?? "recommended";
  const sortBy = rawSort === "distance" && !hasDist ? "recommended" : rawSort;

  const rootTitle =
    research?.headline ||
    research?.anchor?.displayName ||
    research?.weather?.city ||
    "Overview";
  const routeHistory = existing?.routeHistory
    ? normalizePAppRouteHistory(existing.routeHistory, rootTitle)
    : createPAppRouteHistory(rootTitle);

  return {
    sortBy,
    viewMode,
    shortlistedIds: Array.isArray(existing?.shortlistedIds)
      ? Array.from(new Set(existing.shortlistedIds))
      : [],
    activeDetailItemId: existing?.activeDetailItemId ?? null,
    activeRoute: existing?.activeRoute ? { ...existing.activeRoute } : null,
    routeHistory,
    ...(existing?.activeScenarioLabel
      ? { activeScenarioLabel: existing.activeScenarioLabel }
      : {}),
    ...(existing?.activeScenarioItemId
      ? { activeScenarioItemId: existing.activeScenarioItemId }
      : {}),
    ...(existing?.lastPaActionSummary
      ? { lastPaActionSummary: existing.lastPaActionSummary }
      : {}),
    ...(existing?.lastPaActionAt ? { lastPaActionAt: existing.lastPaActionAt } : {}),
  };
}
