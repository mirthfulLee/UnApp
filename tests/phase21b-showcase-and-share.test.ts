import assert from "node:assert/strict";
import test from "node:test";
import { smartTruncate } from "../src/smartTruncate.ts";
import { buildActiveSurfaceContext } from "../src/surfaceContext.ts";
import {
  buildShareSnapshotPayload,
  generateShareSnapshotHtml,
} from "../src/shareSnapshot.ts";
import { blankWorkspace, type Task } from "../src/model.ts";

test("smartTruncate strips trailing ASCII period so it never emits four-dot ellipses", () => {
  const input = "Good speech intelligibility in ordinary office conditions. Extra details follow.";
  const out = smartTruncate(input, 60);
  assert.ok(!out.includes("...."), `Unexpected four dots: ${out}`);
  assert.ok(!out.includes(".…"), `Unexpected period before ellipsis: ${out}`);
  assert.ok(out.endsWith("…"));
});

test("surfaceContext serializes activeScenario into pappState cleanly within byte cap", () => {
  const ws = blankWorkspace();
  const task: Task = {
    id: "papp-compare-1",
    kind: "decision",
    title: "ANC Headphones",
    goal: "Compare wireless ANC headphones",
    lead: "Personal",
    note: "",
    input: "",
    calls: 0,
    plan: {
      route: "solo",
      title: "ANC Headphones",
      answer: "Compare candidates",
      subjects: [],
      steps: [],
    },
    reports: [],
    limits: [],
    research: {
      version: 1,
      query: "Compare wireless ANC headphones",
      queriedAt: new Date().toISOString(),
      headline: "Wireless ANC Headphones",
      recommendations: [
        {
          id: "sony-720n",
          title: "Sony WH-CH720N",
          name: "Sony WH-CH720N",
          category: "Over-Ear ANC",
          highlights: "192 g featherweight comfort",
          summary: "192 g featherweight comfort",
          environment: "general",
        },
      ],
      guides: [],
      sources: [],
      interactionState: {
        sortBy: "recommended",
        viewMode: "cards",
        shortlistedIds: [],
        activeDetailItemId: null,
        activeRoute: null,
        activeScenarioLabel: "Best for 8h Coding",
        activeScenarioItemId: "sony-720n",
      },
    },
  };
  ws.tasks = [task];
  ws.active = task.id;

  const ctx = buildActiveSurfaceContext(ws);
  assert.ok(ctx?.pappState);
  assert.deepEqual(ctx.pappState.activeScenario, {
    label: "Best for 8h Coding",
    itemId: "sony-720n",
  });
});

test("shareSnapshot exports scenarioPicks, specs, ratings, pros, and tradeoffs into offline HTML cleanly", () => {
  const task: Task = {
    id: "papp-share-1",
    kind: "decision",
    title: "ANC Headphones",
    goal: "Compare ANC headphones",
    lead: "Personal",
    note: "",
    input: "",
    calls: 0,
    plan: { route: "solo", title: "ANC Headphones", answer: "Summary", subjects: [], steps: [] },
    reports: [],
    limits: [],
    research: {
      version: 1,
      query: "Compare ANC headphones",
      queriedAt: new Date().toISOString(),
      headline: "ANC Headphones Under $250",
      takeawayEn: "Sony WH-CH720N leads on comfort.",
      recommendations: [
        {
          id: "sony-720n",
          title: "Sony WH-CH720N",
          name: "Sony WH-CH720N",
          category: "Over-Ear ANC",
          bestFor: "Best for 8h Coding",
          summary: "Ultra-light 192 g over-ear headphones.",
          highlights: "Ultra-light 192 g over-ear headphones.",
          specs: [
            { label: "Price", value: "$150" },
            { label: "Weight", value: "192 g" },
          ],
          ratings: [
            { dimension: "Comfort", score: 9.3, maxScore: 10, note: "Featherweight" },
            { dimension: "ANC", score: 7.4, maxScore: 10 },
          ],
          pros: ["Featherweight 192 g frame"],
          tradeoffs: ["No hardshell case"],
          environment: "general",
        },
      ],
      guides: [],
      sources: [],
      scenarioPicks: [
        {
          scenarioLabel: "Best for 8h Coding",
          entityId: "sony-720n",
          entityName: "Sony WH-CH720N",
          winningMetric: "192 g · 35h ANC",
          verdict: "Lightest option for full-day wear.",
        },
      ],
      composition: {
        moodPalette: "ocean-indigo",
        layoutTopology: "comparison-arena",
        blocks: [],
        scenarioPicks: [
          {
            scenarioLabel: "Best for 8h Coding",
            entityId: "sony-720n",
            entityName: "Sony WH-CH720N",
            winningMetric: "192 g · 35h ANC",
            verdict: "Lightest option for full-day wear.",
          },
        ],
      },
    },
  };

  const payload = buildShareSnapshotPayload(task, { language: "en" });
  assert.equal(payload.scenarioPicks?.length, 1);
  assert.equal(payload.items[0].bestFor, "Best for 8h Coding");
  assert.equal(payload.items[0].specs?.length, 2);
  assert.equal(payload.items[0].ratings?.length, 2);
  assert.equal(payload.items[0].pros?.[0], "Featherweight 192 g frame");
  assert.equal(payload.items[0].tradeoffs?.[0], "No hardshell case");

  const html = generateShareSnapshotHtml(task, { language: "en" });
  assert.ok(html.includes("scenarioStrip"));
  assert.ok(html.includes("Best for 8h Coding"));
  assert.ok(html.includes("192 g"));
  assert.ok(!html.includes("placeholder-banner"));
});
