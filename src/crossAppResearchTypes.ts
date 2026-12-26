import type { WeatherForecastResult } from "./servicePluginTypes.ts";

export type ResearchProgressUpdate = {
  stage: "decompose" | "weather" | "guides" | "maps" | "enrich" | "synthesize";
  label: string;
  labelZh: string;
  plugins: string[];
};

export type ResearchAnchor = {
  label: string;
  displayName: string;
  lat: number;
  lng: number;
  city?: string;
  geocoder?: string;
};

export type ResearchGuideItem = {
  title: string;
  url: string;
  snippet: string;
  contentExcerpt?: string;
  source: string;
  publishedAt?: string;
};

export type ResearchVenueRecommendation = {
  id: string;
  name: string;
  category: string;
  highlights: string;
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

export type CrossAppPrefetchedData = {
  version: 1;
  query: string;
  queriedAt: string;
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
};

export const RESEARCH_BUNDLE_DATASET_ID = "research:bundle" as const;
