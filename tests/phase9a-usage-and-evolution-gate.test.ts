import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  PA_EVOLUTION_COOLDOWN_MS,
  PA_EVOLUTION_MIN_RECENT_TURNS,
  collectWorkspaceEvolutionActivity,
  evaluatePaAutoEvolutionEligibility,
  type PaEvolutionTurnRecord,
} from "../src/evolutionGate.ts";
import { seed } from "../src/demoFixtures.ts";
import { dueAt, enqueue } from "../src/reflection.ts";
import {
  createInitialHarnessState,
  recordCorrectionTrace,
  runShadowEvolutionCycle,
} from "../src/harness/index.ts";
import {
  aggregateUnappUsageByAgent,
  clearAgentUsageCache,
  estimateTokensFromText,
  getAgentsUsageSnapshot,
  localDayKey,
  parseAntigravityUsageStdout,
  parseClaudeOAuthUsageResponse,
  parseCodexRateLimitsPayload,
  readUsageLedger,
  recordUnappUsage,
  sanitizeAgentsUsageSnapshot,
  scanClaudeLocalSessions,
  scanCodexLocalSessions,
} from "../bridge/agentUsage.ts";
import { allowedAgentUsage, isAgentUsageUrl } from "../bridge/http.ts";
import { privateBridge } from "../bridge/preview.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

// ── 1. Usage-Frequency & New-Signal Gated PA Self-Evolution ────────────────

test("evaluatePaAutoEvolutionEligibility: sparse usage skips with 0 tokens even after 48h cooldown", () => {
  const now = Date.UTC(2026, 11, 26, 12, 0, 0);
  const lastReflectedAt = now - 48 * HOUR_MS;
  const res = evaluatePaAutoEvolutionEligibility({
    paused: false,
    lastReflectedAt,
    now,
    turns: [
      { at: now - 36 * HOUR_MS, pappId: "papp-1", status: "completed", user: "Plan trip", answer: "Done" },
      { at: now - 12 * HOUR_MS, pappId: "papp-1", status: "completed", user: "Add packing", answer: "Updated" },
    ],
    explicitSignals: [
      { at: now - 10 * HOUR_MS, kind: "pin" },
      { at: now - 8 * HOUR_MS, kind: "snapshot" },
      { at: now - 6 * HOUR_MS, kind: "preference" },
    ],
  });
  assert.equal(res.eligible, false);
  assert.equal(res.reason, "low-recent-frequency");
  assert.equal(res.recentTurns72h, 2);
  assert.equal(res.recentDistinctPapps72h, 1);
  assert.equal(res.unconsolidatedTurns, 2);
  assert.equal(res.requiredTurns, PA_EVOLUTION_MIN_RECENT_TURNS);
});

test("evaluatePaAutoEvolutionEligibility: old burst 5 days ago with 0 recent turns skips cleanly", () => {
  const now = Date.UTC(2026, 11, 26, 12, 0, 0);
  const fiveDaysAgo = now - 5 * DAY_MS;
  const turns: PaEvolutionTurnRecord[] = Array.from({ length: 10 }, (_, i) => ({
    at: fiveDaysAgo + i * 60_000,
    pappId: `papp-${i % 4}`,
    status: "completed",
    user: `Turn ${i}`,
    answer: `Reply ${i}`,
  }));

  const res = evaluatePaAutoEvolutionEligibility({
    paused: false,
    lastReflectedAt: null,
    now,
    turns,
  });
  assert.equal(res.eligible, false);
  assert.equal(res.reason, "low-recent-frequency");
  assert.equal(res.recentTurns72h, 0);
  assert.equal(res.unconsolidatedTurns, 10);
});

test("evaluatePaAutoEvolutionEligibility: active burst passes via 6+ turns OR 3+ distinct PApps + new signals", () => {
  const now = Date.UTC(2026, 11, 26, 12, 0, 0);
  const lastReflectedAt = now - 30 * HOUR_MS;

  // Path A (R60 Cross-Task Diversity Gate): 6 turns on ONE single PApp must NOT auto-promote!
  const singlePappTurns: PaEvolutionTurnRecord[] = Array.from({ length: 6 }, (_, i) => ({
    at: now - (20 - i) * HOUR_MS,
    pappId: "papp-focus",
    pappTitle: "周末旅行规划",
    status: "completed",
    user: `Step ${i}`,
    answer: `Built ${i}`,
  }));
  const resSinglePapp = evaluatePaAutoEvolutionEligibility({
    paused: false,
    lastReflectedAt,
    now,
    turns: singlePappTurns,
  });
  assert.equal(resSinglePapp.eligible, false);
  assert.equal(resSinglePapp.reason, "insufficient-task-diversity");

  // Path A2: 6 completed turns across 2 distinct PApps with non-similar topics within 72h -> eligible!
  const turnsA: PaEvolutionTurnRecord[] = Array.from({ length: 6 }, (_, i) => ({
    at: now - (20 - i) * HOUR_MS,
    pappId: i < 3 ? "papp-focus-a" : "papp-focus-b",
    pappTitle: i < 3 ? "周末旅行规划" : "年度书单追踪",
    status: "completed",
    user: `Step ${i}`,
    answer: `Built ${i}`,
  }));
  const resA = evaluatePaAutoEvolutionEligibility({
    paused: false,
    lastReflectedAt,
    now,
    turns: turnsA,
  });
  assert.equal(resA.eligible, true);
  assert.equal(resA.reason, "ready");
  assert.equal(resA.recentTurns72h, 6);
  assert.equal(resA.unconsolidatedTurns, 6);

  // Path B: 3 distinct PApps in last 72h + 3 explicit curation signals since lastReflectedAt
  const turnsB: PaEvolutionTurnRecord[] = [
    { at: now - 10 * HOUR_MS, pappId: "papp-a", status: "completed" },
    { at: now - 8 * HOUR_MS, pappId: "papp-b", status: "completed" },
    { at: now - 4 * HOUR_MS, pappId: "papp-c", status: "completed" },
  ];
  const resB = evaluatePaAutoEvolutionEligibility({
    paused: false,
    lastReflectedAt,
    now,
    turns: turnsB,
    explicitSignals: [
      { at: now - 9 * HOUR_MS, kind: "pin" },
      { at: now - 6 * HOUR_MS, kind: "ui-choice" },
      { at: now - 2 * HOUR_MS, kind: "snapshot" },
    ],
  });
  assert.equal(resB.eligible, true);
  assert.equal(resB.reason, "ready");
  assert.equal(resB.recentDistinctPapps72h, 3);
  assert.equal(resB.unconsolidatedSignals, 3);

  // Gate 3 check: 3 distinct PApps in 72h, but insufficient new signals since lastReflectedAt
  const resLowEvidence = evaluatePaAutoEvolutionEligibility({
    paused: false,
    lastReflectedAt: now - 25 * HOUR_MS,
    now,
    turns: [
      { at: now - 50 * HOUR_MS, pappId: "papp-a", status: "completed" },
      { at: now - 40 * HOUR_MS, pappId: "papp-b", status: "completed" },
      { at: now - 5 * HOUR_MS, pappId: "papp-c", status: "completed" },
    ],
    explicitSignals: [{ at: now - 4 * HOUR_MS, kind: "pin" }],
  });
  assert.equal(resLowEvidence.eligible, false);
  assert.equal(resLowEvidence.reason, "insufficient-new-signals");
  assert.equal(resLowEvidence.recentDistinctPapps72h, 3);
  assert.equal(resLowEvidence.unconsolidatedTurns, 1);
  assert.equal(resLowEvidence.unconsolidatedSignals, 1);
});

test("evaluatePaAutoEvolutionEligibility: paused, <24h cooldown, failed/aborted turns, and manual bypass", () => {
  const now = Date.UTC(2026, 11, 26, 12, 0, 0);
  const richTurns: PaEvolutionTurnRecord[] = Array.from({ length: 8 }, (_, i) => ({
    at: now - (i + 1) * HOUR_MS,
    pappId: `papp-${i % 4}`,
    status: "completed",
  }));

  // Paused PA
  const paused = evaluatePaAutoEvolutionEligibility({
    paused: true,
    lastReflectedAt: null,
    now,
    turns: richTurns,
  });
  assert.equal(paused.eligible, false);
  assert.equal(paused.reason, "paused");

  // < 24h cooldown
  const cooling = evaluatePaAutoEvolutionEligibility({
    paused: false,
    lastReflectedAt: now - 10 * HOUR_MS,
    now,
    turns: richTurns,
  });
  assert.equal(cooling.eligible, false);
  assert.equal(cooling.reason, "cooldown");
  assert.equal(cooling.cooldownRemainingMs, PA_EVOLUTION_COOLDOWN_MS - 10 * HOUR_MS);

  // Failed, aborted, and empty draft turns are excluded from frequency counts
  const noisy = evaluatePaAutoEvolutionEligibility({
    paused: false,
    lastReflectedAt: null,
    now,
    turns: [
      { at: now - 2 * HOUR_MS, pappId: "p1", status: "completed", user: "Hello", answer: "Hi" },
      { at: now - 2 * HOUR_MS, pappId: "p2", status: "failed", user: "Fail 1", answer: "Err" },
      { at: now - 2 * HOUR_MS, pappId: "p3", status: "aborted", user: "Abort 1", answer: "" },
      { at: now - 2 * HOUR_MS, pappId: "p4", status: "completed", user: "   ", answer: "Empty draft" },
      { at: now - 2 * HOUR_MS, pappId: "p5", status: "completed", user: "No answer", answer: "  " },
      { at: now - 1 * HOUR_MS, pappId: "p6", status: "failed" },
      { at: now - 1 * HOUR_MS, pappId: "p7", status: "aborted" },
    ],
  });
  assert.equal(noisy.eligible, false);
  assert.equal(noisy.reason, "low-recent-frequency");
  assert.equal(noisy.recentTurns72h, 1);
  assert.equal(noisy.recentDistinctPapps72h, 1);

  // Manual trigger ALWAYS bypasses automatic frequency & cooldown gates
  const manualBypass = evaluatePaAutoEvolutionEligibility({
    paused: false,
    lastReflectedAt: now - HOUR_MS,
    now,
    turns: [],
    manual: true,
  });
  assert.equal(manualBypass.eligible, true);
  assert.equal(manualBypass.reason, "ready");
});

test("Soul dueAt & Harness runShadowEvolutionCycle enforce frequency gate silently without advancing timestamps", () => {
  const now = Date.UTC(2026, 11, 26, 14, 0, 0);
  const ws = seed();
  const m = ws.personal.personal;
  m.evolution.reflection.enabled = true;
  enqueue(m, "Please end app titles with Journal.", "直接反馈", undefined, now - 2 * HOUR_MS);

  // Sparse workspace -> automatic Soul reflection returns Infinity (0-token skip) and preserves queue
  const sparseActivity = collectWorkspaceEvolutionActivity(ws, { now });
  assert.equal(dueAt(m, false, 0, sparseActivity), Infinity);
  assert.equal(m.evolution.reflection.queue.length, 1);
  assert.equal(m.evolution.reflection.last, undefined);
  // Manual reflection still allowed immediately
  assert.equal(dueAt(m, true, 0, sparseActivity), 0);

  // Harness automatic cycle with sparse activity -> silent skip, lastAutoRunAt remains 0
  let hState = createInitialHarnessState();
  for (let i = 1; i <= 2; i += 1) {
    hState = {
      ...hState,
      traces: recordCorrectionTrace(hState.traces, {
        id: `tr_gate_${i}`,
        intentCue: `Create notifications inbox ${i}`,
        archetypeId: "inbox",
        preset: "github",
        initial: {
          archetypeId: "inbox",
          preset: "github",
          layout: "cards",
          fieldIds: ["subject", "sender"],
          fieldLabels: ["Subject", "Sender"],
          hiddenBlocks: [],
          openItemMode: "drawer",
          hasChart: false,
        },
        correction: {
          kind: "patch",
          ops: [{ op: "layout", value: "table" }],
        },
        outcome: {
          finalArchetypeId: "inbox",
          finalLayout: "table",
          addedFields: [],
        },
      }),
    };
  }
  const skippedHarness = runShadowEvolutionCycle(hState, {
    manual: false,
    now,
    lang: "en",
    activity: sparseActivity,
  });
  assert.equal(skippedHarness.ran, false);
  assert.equal(skippedHarness.reason, "low_recent_frequency");
  assert.equal(skippedHarness.state.lastAutoRunAt, 0);

  // Manual Harness evolution bypasses frequency gate immediately
  const manualHarness = runShadowEvolutionCycle(hState, {
    manual: true,
    now,
    lang: "en",
    activity: sparseActivity,
  });
  assert.equal(manualHarness.ran, true);
  assert.equal(manualHarness.accepted.length, 1);

  // Active workspace with 6 recent completed turns across >=2 distinct PApps enables automatic Soul reflection & Harness evolution
  const firstTask = ws.tasks[0];
  const secondTask = ws.tasks[1];
  assert.ok(firstTask && secondTask);
  firstTask.turns = Array.from({ length: 3 }, (_, i) => ({
    id: `turn-a-${i}`,
    user: `Request A ${i}`,
    answer: `Completed A ${i}`,
    at: now - (6 - i) * 30 * 60_000,
    author: "Personal",
  }));
  secondTask.turns = Array.from({ length: 3 }, (_, i) => ({
    id: `turn-b-${i}`,
    user: `Request B ${i}`,
    answer: `Completed B ${i}`,
    at: now - (3 - i) * 30 * 60_000,
    author: "Personal",
  }));
  const activeActivity = collectWorkspaceEvolutionActivity(ws, { now });
  assert.ok(Number.isFinite(dueAt(m, false, 0, activeActivity)));
  const activeHarness = runShadowEvolutionCycle(hState, {
    manual: false,
    now,
    lang: "en",
    activity: activeActivity,
  });
  assert.equal(activeHarness.ran, true);
  assert.equal(activeHarness.eligibility?.eligible, true);
  assert.equal(activeHarness.state.lastAutoRunAt, now);
});

// ── 2. Agent Usage Ledger, Parsers, Privacy Scrubbing & HTTP Contract ──────

test("UnApp usage ledger records 0600 file, UTF-8 fallback estimates, and aggregates today/7d/30d ranges", () => {
  const dir = mkdtempSync(join(tmpdir(), "unapp-usage-ledger-test-"));
  const ledgerFile = join(dir, "usage-ledger.json");
  const env = { ...process.env, UNAPP_USAGE_LEDGER: ledgerFile };
  const now = Date.UTC(2026, 11, 26, 15, 0, 0);

  try {
    // Today: Codex with exact reported header
    recordUnappUsage({
      agentId: "codex",
      modelId: "gpt-5.4",
      ok: true,
      reportedUsageHeader: JSON.stringify({
        input_tokens: 1200,
        output_tokens: 350,
        cached_input_tokens: 800,
      }),
      durationMs: 1450,
      now,
      env,
    });
    // Today: Antigravity without reported usage -> clean UTF-8 estimate
    const promptText = "Build a weekly meal planner with shopping checklist";
    const responseText = '{"action":"design","spec":{"title":"Meal Planner"}}';
    recordUnappUsage({
      agentId: "antigravity",
      ok: true,
      promptText,
      responseText,
      durationMs: 2100,
      now,
      env,
    });
    // Today: error request recorded accurately
    recordUnappUsage({
      agentId: "codex",
      modelId: "gpt-5.4",
      ok: false,
      inputTokens: 100,
      outputTokens: 0,
      durationMs: 500,
      now: now + 1000,
      env,
    });
    // 3 days ago: included in 7d & 30d, excluded from today
    recordUnappUsage({
      agentId: "codex",
      modelId: "gpt-5.4",
      ok: true,
      inputTokens: 2000,
      outputTokens: 500,
      durationMs: 1800,
      now: now - 3 * DAY_MS,
      env,
    });
    // 14 days ago: included in 30d, excluded from today & 7d
    recordUnappUsage({
      agentId: "claude",
      modelId: "claude-sonnet",
      ok: true,
      inputTokens: 4000,
      outputTokens: 900,
      durationMs: 2500,
      now: now - 14 * DAY_MS,
      env,
    });
    // 45 days ago: excluded from all 3 ranges
    recordUnappUsage({
      agentId: "claude",
      modelId: "claude-sonnet",
      ok: true,
      inputTokens: 9999,
      outputTokens: 9999,
      now: now - 45 * DAY_MS,
      env,
    });

    const mode = statSync(ledgerFile).mode & 0o777;
    assert.equal(mode, 0o600, "Usage ledger file must have strict 0600 permissions");

    const ledger = readUsageLedger(env);
    assert.equal(ledger.buckets.length, 5);
    assert.equal(ledger.buckets[0].day, localDayKey(now));

    const todayAgg = aggregateUnappUsageByAgent(ledger, "today", now);
    const codexToday = todayAgg.get("codex");
    assert.ok(codexToday);
    assert.equal(codexToday.requests, 2);
    assert.equal(codexToday.errorRequests, 1);
    assert.equal(codexToday.inputTokens, 1300);
    assert.equal(codexToday.outputTokens, 350);
    assert.equal(codexToday.cachedInputTokens, 800);
    assert.equal(codexToday.totalTokens, 1650);

    const agyToday = todayAgg.get("antigravity");
    assert.ok(agyToday);
    assert.equal(agyToday.inputTokens, estimateTokensFromText(promptText));
    assert.equal(agyToday.outputTokens, estimateTokensFromText(responseText));
    assert.equal(todayAgg.get("claude"), undefined);

    const weekAgg = aggregateUnappUsageByAgent(ledger, "7d", now);
    assert.equal(weekAgg.get("codex")?.requests, 3);
    assert.equal(weekAgg.get("codex")?.totalTokens, 1650 + 2500);
    assert.equal(weekAgg.get("claude"), undefined);

    const monthAgg = aggregateUnappUsageByAgent(ledger, "30d", now);
    assert.equal(monthAgg.get("claude")?.requests, 1);
    assert.equal(monthAgg.get("claude")?.totalTokens, 4900);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Rate-limit window normalization, local transcript scanning, and privacy scrubbing", () => {
  // Codex RPC payload (seconds -> ms normalization + clamping)
  const codexParsed = parseCodexRateLimitsPayload({
    rateLimits: {
      planType: "prolite",
      primary: { usedPercent: 19.4, windowDurationMins: 300, resetsAt: 1798849885 },
      secondary: { usedPercent: 108, windowDurationMins: 10080, resetsAt: 1799454685 },
    },
  });
  assert.equal(codexParsed.planLabel, "prolite");
  assert.equal(codexParsed.windows.length, 2);
  assert.equal(codexParsed.windows[0].id, "5h");
  assert.equal(codexParsed.windows[0].usedPercent, 19);
  assert.equal(codexParsed.windows[0].resetsAt, 1798849885 * 1000);
  assert.equal(codexParsed.windows[1].id, "7d");
  assert.equal(codexParsed.windows[1].usedPercent, 100);

  // Antigravity CLI JSON envelope (remaining_fraction -> usedPercent, skip disabled)
  const agyStdout = JSON.stringify({
    conversation_id: "",
    status: "SUCCESS",
    num_turns: 0,
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              {
                id: "gemini-5h",
                name: "5h",
                window: "5h",
                remaining_fraction: 0.63,
                reset_time: "2026-12-26T15:04:29Z",
              },
              {
                id: "gemini-weekly",
                name: "Weekly",
                window: "weekly",
                remaining_fraction: 0.54,
                reset_time: "2026-12-27T07:45:43Z",
              },
              {
                id: "disabled-bucket",
                name: "Disabled",
                window: "5h",
                remaining_fraction: 0.1,
                disabled: true,
              },
            ],
          },
        ],
      },
    },
  });
  const agyParsed = parseAntigravityUsageStdout(agyStdout);
  assert.equal(agyParsed.sawModelTurn, false);
  assert.equal(agyParsed.windows.length, 2);
  assert.equal(agyParsed.windows[0].usedPercent, 37);
  assert.equal(agyParsed.windows[0].windowMinutes, 300);
  assert.equal(agyParsed.windows[1].usedPercent, 46);
  assert.equal(agyParsed.windows[1].windowMinutes, 10080);

  // Claude OAuth response parser
  const claudeWin = parseClaudeOAuthUsageResponse({
    five_hour: { utilization: 22.7, resets_at: "2026-12-26T18:00:00Z" },
    seven_day: { utilization: 61, resets_at: "2027-01-01T00:00:00Z" },
  });
  assert.equal(claudeWin.length, 2);
  assert.equal(claudeWin[0].usedPercent, 23);
  assert.equal(claudeWin[1].usedPercent, 61);

  // Bounded local transcript scanning on isolated temp dirs
  const scanRoot = mkdtempSync(join(tmpdir(), "unapp-scan-test-"));
  try {
    // Pin reference timestamp to local noon on 2026-12-26 so sliding-window "today"
    // checks remain 100% deterministic across midnight rollovers and all timezones.
    const now = new Date(2026, 11, 26, 12, 0, 0).getTime();
    const codexSessDir = join(scanRoot, "codex", "sessions", "2026", "12", "26");
    mkdirSync(codexSessDir, { recursive: true });
    writeFileSync(
      join(codexSessDir, "rollout-1.jsonl"),
      JSON.stringify({
        timestamp: new Date(now - 600_000).toISOString(),
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              input_tokens: 1500,
              cached_input_tokens: 1000,
              output_tokens: 250,
            },
          },
          rate_limits: {
            primary: { used_percent: 33, window_minutes: 300, resets_at: 1798849885 },
            plan_type: "plus",
          },
        },
      }) + "\n",
      "utf8",
    );
    const codexScan = scanCodexLocalSessions({
      codexHome: join(scanRoot, "codex"),
      range: "today",
      now,
    });
    assert.equal(codexScan.hostCliUsage?.sessions, 1);
    assert.equal(codexScan.hostCliUsage?.inputTokens, 1500);
    assert.equal(codexScan.hostCliUsage?.outputTokens, 250);
    assert.equal(codexScan.fallbackQuota?.windows[0].usedPercent, 33);

    const claudeProjDir = join(scanRoot, "claude", "projects", "demo-proj");
    mkdirSync(claudeProjDir, { recursive: true });
    writeFileSync(
      join(claudeProjDir, "session-1.jsonl"),
      [
        JSON.stringify({
          timestamp: new Date(now - 300_000).toISOString(),
          message: {
            id: "msg-1",
            usage: {
              input_tokens: 200,
              cache_creation_input_tokens: 100,
              cache_read_input_tokens: 700,
              output_tokens: 150,
            },
          },
        }),
        // Duplicate message.id should be deduplicated
        JSON.stringify({
          timestamp: new Date(now - 299_000).toISOString(),
          message: {
            id: "msg-1",
            usage: {
              input_tokens: 200,
              cache_creation_input_tokens: 100,
              cache_read_input_tokens: 700,
              output_tokens: 150,
            },
          },
        }),
      ].join("\n") + "\n",
      "utf8",
    );
    const claudeScan = scanClaudeLocalSessions({
      claudeDir: join(scanRoot, "claude"),
      range: "today",
      now,
    });
    assert.equal(claudeScan?.sessions, 1);
    assert.equal(claudeScan?.inputTokens, 1000);
    assert.equal(claudeScan?.cachedInputTokens, 700);
    assert.equal(claudeScan?.outputTokens, 150);
  } finally {
    rmSync(scanRoot, { recursive: true, force: true });
  }

  // Privacy redline: strip emails, API keys, Bearer tokens, and absolute paths
  const dirty = sanitizeAgentsUsageSnapshot({
    range: "7d",
    generatedAt: Date.now(),
    cached: false,
    agents: [
      {
        agentId: "codex",
        label: "Codex alice@example.com sk-1234567890abcdef123456",
        available: true,
        quotaStatus: "ok",
        planLabel: "plus Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc12345",
        windows: [
          {
            id: "5h",
            label: "5h /Users/alice/.codex/auth.json",
            group: "Team bob@corp.io",
            usedPercent: 45,
            windowMinutes: 300,
            resetsAt: 1798849885,
          },
        ],
        unappUsage: {
          range: "7d",
          requests: 1,
          inputTokens: 100,
          outputTokens: 50,
          totalTokens: 150,
          lastUsedAt: Date.now(),
        },
        updatedAt: Date.now(),
      },
    ],
  });
  const serialized = JSON.stringify(dirty);
  assert.doesNotMatch(serialized, /alice@example\.com|bob@corp\.io/);
  assert.doesNotMatch(serialized, /sk-1234567890abcdef/);
  assert.doesNotMatch(serialized, /Bearer|eyJhbGci/);
  assert.doesNotMatch(serialized, /\/Users\/alice/);
});

test("GET /api/agents/usage enforces same-origin guards, validates range, caches 60s, and respects refresh=1", async () => {
  // URL & header guards
  assert.equal(isAgentUsageUrl("/api/agents/usage"), true);
  assert.equal(isAgentUsageUrl("/api/agents/usage?range=7d&refresh=1"), true);
  assert.equal(isAgentUsageUrl("/api/agents/usage?range=7d;whoami"), false);
  assert.equal(
    allowedAgentUsage(
      {
        url: "/api/agents/usage?range=7d",
        method: "GET",
        headers: {
          host: "127.0.0.1:4312",
          "sec-fetch-site": "same-origin",
          "x-personal-agent": "1",
        },
      },
      { UNAPP_PORT: "4312" },
    ),
    true,
  );
  assert.equal(
    allowedAgentUsage(
      {
        url: "/api/agents/usage?range=7d",
        method: "GET",
        headers: {
          host: "127.0.0.1:4312",
          "sec-fetch-site": "cross-site",
          "x-personal-agent": "1",
        },
      },
      { UNAPP_PORT: "4312" },
    ),
    false,
  );

  const dir = mkdtempSync(join(tmpdir(), "unapp-usage-http-test-"));
  const ledgerFile = join(dir, "usage-ledger.json");
  const runtimeFile = join(dir, "runtime.json");
  const prevEnv = {
    UNAPP_USAGE_LEDGER: process.env.UNAPP_USAGE_LEDGER,
    UNAPP_RUNTIME_CONFIG: process.env.UNAPP_RUNTIME_CONFIG,
    UNAPP_USAGE_FIXTURE_JSON: process.env.UNAPP_USAGE_FIXTURE_JSON,
    UNAPP_PORT: process.env.UNAPP_PORT,
  };

  process.env.UNAPP_USAGE_LEDGER = ledgerFile;
  process.env.UNAPP_RUNTIME_CONFIG = runtimeFile;
  process.env.UNAPP_USAGE_FIXTURE_JSON = JSON.stringify({
    agents: {
      codex: {
        quotaStatus: "ok",
        planLabel: "plus",
        windows: [
          {
            id: "5h",
            label: "5h",
            usedPercent: 28,
            windowMinutes: 300,
            resetsAt: Date.now() + 2 * HOUR_MS,
          },
        ],
      },
      antigravity: {
        quotaStatus: "ok",
        windows: [
          {
            id: "gemini-weekly",
            label: "Gemini Models · 7d",
            group: "Gemini Models",
            usedPercent: 46,
            windowMinutes: 10080,
            resetsAt: Date.now() + 2 * DAY_MS,
          },
        ],
      },
    },
  });
  clearAgentUsageCache();

  // Seed one UnApp ledger entry
  recordUnappUsage({
    agentId: "codex",
    modelId: "gpt-5.4",
    ok: true,
    inputTokens: 900,
    outputTokens: 300,
    durationMs: 850,
  });

  // Direct snapshot test + caching
  const s1 = await getAgentsUsageSnapshot({ range: "7d", refresh: false });
  assert.equal(s1.range, "7d");
  assert.equal(s1.cached, false);
  const codex1 = s1.agents.find((a) => a.agentId === "codex");
  assert.ok(codex1);
  assert.equal(codex1.quotaStatus, "ok");
  assert.equal(codex1.windows[0].usedPercent, 28);
  assert.equal(codex1.unappUsage.totalTokens, 1200);

  const s2 = await getAgentsUsageSnapshot({ range: "7d", refresh: false });
  assert.equal(s2.cached, true);
  const s3 = await getAgentsUsageSnapshot({ range: "7d", refresh: true });
  assert.equal(s3.cached, false);

  // Isolated ephemeral HTTP server using privateBridge middleware (never touches port 4217!)
  const middlewares: Array<
    (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void
  > = [];
  const hook = privateBridge.configurePreviewServer;
  if (typeof hook === "function") {
    hook.call(
      {} as never,
      {
        config: {
          root: process.cwd(),
          build: { outDir: "dist" },
          preview: { host: "127.0.0.1", headers: {} },
        },
        middlewares: {
          use: (
            fn: (
              req: http.IncomingMessage,
              res: http.ServerResponse,
              next: () => void,
            ) => void,
          ) => middlewares.push(fn),
        },
      } as never,
    );
  }

  const server = http.createServer((req, res) => {
    const mw = middlewares[0];
    if (!mw) {
      res.writeHead(404);
      res.end();
      return;
    }
    mw(req, res, () => {
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  process.env.UNAPP_PORT = String(port);

  const fetchJson = (path: string, headers: Record<string, string>) =>
    new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const req = http.request(
        { hostname: "127.0.0.1", port, path, method: "GET", headers },
        (res) => {
          let raw = "";
          res.setEncoding("utf8");
          res.on("data", (c) => (raw += c));
          res.on("end", () => {
            try {
              resolve({ status: res.statusCode ?? 0, body: JSON.parse(raw) });
            } catch {
              resolve({ status: res.statusCode ?? 0, body: {} });
            }
          });
        },
      );
      req.on("error", reject);
      req.end();
    });

  try {
    // Missing X-Personal-Agent -> 403
    const denied = await fetchJson("/api/agents/usage?range=7d", {
      host: `127.0.0.1:${port}`,
      "sec-fetch-site": "same-origin",
    });
    assert.equal(denied.status, 403);

    // Invalid range -> 400
    const badRange = await fetchJson("/api/agents/usage?range=999d", {
      host: `127.0.0.1:${port}`,
      "sec-fetch-site": "same-origin",
      "x-personal-agent": "1",
    });
    assert.equal(badRange.status, 400);

    // Valid request -> 200 with deterministic fixture + UnApp ledger stats
    const ok = await fetchJson("/api/agents/usage?range=today&refresh=1", {
      host: `127.0.0.1:${port}`,
      "sec-fetch-site": "same-origin",
      "x-personal-agent": "1",
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.range, "today");
    assert.equal(ok.body.cached, false);
    assert.ok(Array.isArray(ok.body.agents));
    const agents = ok.body.agents as Array<{
      agentId: string;
      quotaStatus: string;
      unappUsage: { totalTokens: number; requests: number };
      windows: Array<{ usedPercent: number }>;
    }>;
    const codexHttp = agents.find((a) => a.agentId === "codex");
    assert.ok(codexHttp);
    assert.equal(codexHttp.quotaStatus, "ok");
    assert.equal(codexHttp.unappUsage.requests, 1);
    assert.equal(codexHttp.unappUsage.totalTokens, 1200);
    const agyHttp = agents.find((a) => a.agentId === "antigravity");
    assert.ok(agyHttp);
    assert.equal(agyHttp.windows[0].usedPercent, 46);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    clearAgentUsageCache();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
