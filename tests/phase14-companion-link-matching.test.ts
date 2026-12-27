import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  COMPANION_PROTOCOL_VERSION,
  MobileCompanionManager,
  deriveAccessKeyProof,
  deriveAccessKeyVerifier,
} from "../bridge/mobileCompanion.ts";
import {
  readMobileCompanionConfig,
  writeMobileCompanionConfig,
} from "../bridge/runtimeConfig.ts";
import {
  computeAccessKeyProof,
  hmacSha256HexPure,
  sha256HexPure,
} from "../src/companionCrypto.ts";
import { normalizeDesktopLinkInput } from "../src/desktopLinkClient.ts";
import { StorageController } from "../src/storage/index.ts";

async function waitForHttp(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status === 401 || res.status === 403) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for server at ${url}`);
}

test("Phase 14 R51: smart desktop link normalization supports IPv4, Tailscale, IPv6, HTTPS domains, ?pair= extraction, and mixed-content guard", () => {
  // IPv4 + explicit port
  const lanPort = normalizeDesktopLinkInput("192.168.31.20:4218", {
    pageProtocol: "http:",
  });
  assert.equal(lanPort.ok, true);
  if (lanPort.ok) {
    assert.deepEqual(lanPort.candidates, ["http://192.168.31.20:4218"]);
  }

  // Tailscale IP without port prefers :4218 then standard :80
  const tsNoPort = normalizeDesktopLinkInput("100.88.1.9", {
    pageProtocol: "http:",
  });
  assert.equal(tsNoPort.ok, true);
  if (tsNoPort.ok) {
    assert.deepEqual(tsNoPort.candidates, [
      "http://100.88.1.9:4218",
      "http://100.88.1.9",
    ]);
  }

  // Domain without scheme or port prefers https:// then falls back to http://
  const bareDomain = normalizeDesktopLinkInput("unapp.myhome.dev", {
    pageProtocol: "http:",
  });
  assert.equal(bareDomain.ok, true);
  if (bareDomain.ok) {
    assert.deepEqual(bareDomain.candidates, [
      "https://unapp.myhome.dev",
      "http://unapp.myhome.dev",
    ]);
  }

  // Tailscale MagicDNS domain with explicit companion port
  const tsDomainPort = normalizeDesktopLinkInput("mac.tailnet.ts.net:4218", {
    pageProtocol: "http:",
  });
  assert.equal(tsDomainPort.ok, true);
  if (tsDomainPort.ok) {
    assert.deepEqual(tsDomainPort.candidates, [
      "http://mac.tailnet.ts.net:4218",
      "https://mac.tailnet.ts.net:4218",
    ]);
  }

  // IPv6 bracketed with port and bare IPv6
  const ipv6Port = normalizeDesktopLinkInput("[fd7a:115c::1]:4218", {
    pageProtocol: "http:",
  });
  assert.equal(ipv6Port.ok, true);
  if (ipv6Port.ok) {
    assert.deepEqual(ipv6Port.candidates, ["http://[fd7a:115c::1]:4218"]);
  }
  const ipv6Bare = normalizeDesktopLinkInput("fd7a:115c::1", {
    pageProtocol: "http:",
  });
  assert.equal(ipv6Bare.ok, true);
  if (ipv6Bare.ok) {
    assert.deepEqual(ipv6Bare.candidates, [
      "http://[fd7a:115c::1]:4218",
      "http://[fd7a:115c::1]",
    ]);
  }

  // Full pairing link extracts origin AND one-time ?pair= ticket
  const fullPair = normalizeDesktopLinkInput(
    "https://unapp.myhome.dev/?pair=TicketToken1234567890",
    { pageProtocol: "https:" },
  );
  assert.equal(fullPair.ok, true);
  if (fullPair.ok) {
    assert.deepEqual(fullPair.candidates, ["https://unapp.myhome.dev"]);
    assert.equal(fullPair.extractedTicket, "TicketToken1234567890");
  }

  // Mixed-content detection: HTTPS page entering plain HTTP LAN link
  const mixed1 = normalizeDesktopLinkInput("http://192.168.31.20:4218", {
    pageProtocol: "https:",
  });
  assert.equal(mixed1.ok, false);
  if (!mixed1.ok) assert.equal(mixed1.error, "mixed_content");

  const mixed2 = normalizeDesktopLinkInput("192.168.31.20:4218", {
    pageProtocol: "https:",
  });
  assert.equal(mixed2.ok, false);
  if (!mixed2.ok) assert.equal(mixed2.error, "mixed_content");

  // Rejects bad schemes, credentials, and empty input
  assert.equal(normalizeDesktopLinkInput("").ok, false);
  assert.equal(normalizeDesktopLinkInput("javascript:alert(1)").ok, false);
  assert.equal(normalizeDesktopLinkInput("ftp://example.com").ok, false);
  assert.equal(
    normalizeDesktopLinkInput("https://user:pass@unapp.example.com").ok,
    false,
  );
});

test("Phase 14 R52: pure-TS SHA-256 and HMAC-SHA256 match Node node:crypto bit-for-bit across ASCII, long blocks, and UTF-8", () => {
  const samples = [
    "",
    "abc",
    "unapp-companion-key-v1:host_1234:my-secret-passphrase",
    "你好轻应用🚀".repeat(20),
    "a".repeat(250),
  ];
  for (const s of samples) {
    const expectedHash = createHash("sha256").update(s, "utf8").digest("hex");
    assert.equal(sha256HexPure(s), expectedHash);

    const key = `key-${s.slice(0, 80)}-🔐`;
    const expectedHmac = createHmac("sha256", key)
      .update(s, "utf8")
      .digest("hex");
    assert.equal(hmacSha256HexPure(key, s), expectedHmac);
  }

  // Long HMAC key (> 64 bytes) forces key hashing branch
  const longKey = "K".repeat(96);
  assert.equal(
    hmacSha256HexPure(longKey, "challenge:nonce:iPhone"),
    createHmac("sha256", longKey)
      .update("challenge:nonce:iPhone", "utf8")
      .digest("hex"),
  );

  // Proof helper parity between frontend pure-TS and backend node:crypto
  const hostId = "host_abcdef0123456789";
  const accessKey = "MyRemoteKey#2026";
  const verifier = deriveAccessKeyVerifier(hostId, accessKey);
  const backendProof = deriveAccessKeyProof({
    verifier,
    challengeId: "ch_123",
    nonce: "nonce_xyz",
    deviceName: "小明的 iPhone",
  });
  const frontendProof = computeAccessKeyProof({
    hostId,
    accessKey,
    challengeId: "ch_123",
    nonce: "nonce_xyz",
    deviceName: "小明的 iPhone",
  });
  assert.equal(frontendProof, backendProof);
});

test("Phase 14 R52: host identity 4-char tag persistence, 4-digit match approval lifecycle, and access key challenge-response with lockout & selective revocation", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "unapp-14-mgr-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const env: NodeJS.ProcessEnv = {
    UNAPP_RUNTIME_CONFIG: join(dir, "runtime.json"),
  };

  // External URL persistence + custom QR address discovery
  writeMobileCompanionConfig(
    { enabled: true, port: 4328, externalUrl: "https://unapp.myhome.dev/" },
    env,
  );
  const cfg = readMobileCompanionConfig(env);
  assert.equal(cfg.externalUrl, "https://unapp.myhome.dev");

  const mgr1 = new MobileCompanionManager({
    env,
    desktopName: "StudioMac",
    maxAttempts: 5,
    cooldownMs: 10_000,
  });

  // 1. Stable 4-char hostTag without ambiguous 0/O/1/I/L characters
  const id1 = mgr1.getHostIdentity();
  assert.match(id1.hostTag, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/);
  assert.equal(id1.hasAccessKey, false);

  const mgr2 = new MobileCompanionManager({ env, desktopName: "StudioMac" });
  const id2 = mgr2.getHostIdentity();
  assert.equal(id2.hostId, id1.hostId);
  assert.equal(id2.hostTag, id1.hostTag);

  // Custom externalUrl appears as selectable address capsule and generates custom-domain QR
  const { pairing: customPairing, addresses } = mgr1.createPairing({
    port: 4328,
    externalUrl: cfg.externalUrl,
  });
  assert.equal(addresses[0].kind, "custom");
  assert.equal(addresses[0].url, "https://unapp.myhome.dev");
  assert.ok(customPairing.pairUrl.startsWith("https://unapp.myhome.dev/?pair="));
  assert.ok(customPairing.qrSvg.startsWith("<svg "));

  // Pair one device via 6-digit code so we can verify selective access-key revocation later
  const lanPaired = mgr1.completePairing({
    code: customPairing.code,
    deviceName: "Home iPad",
    clientKey: "192.168.1.10",
  });
  assert.equal(lanPaired.ok, true);
  if (!lanPaired.ok) return;
  assert.equal(lanPaired.hostTag, id1.hostTag);
  assert.equal(lanPaired.device.authMethod, "pairing_code");

  // 2. Method A: 4-digit bidirectional session match approval
  const t0 = 1_800_000_000_000;
  const chA = mgr1.createChallenge({ nowMs: t0 });
  assert.equal(chA.protocol, COMPANION_PROTOCOL_VERSION);
  assert.equal(chA.hostTag, id1.hostTag);
  assert.deepEqual(chA.methods, ["approval_match", "pairing_code"]);

  const mReq = mgr1.requestMatchApproval({
    challengeId: chA.challengeId,
    deviceName: "Pocket Phone",
    userAgent: "Mozilla/5.0 (iPhone)",
    clientKey: "192.168.1.33",
    nowMs: t0 + 100,
  });
  assert.equal(mReq.ok, true);
  if (!mReq.ok) return;
  assert.match(mReq.matchCode, /^\d{4}$/);
  assert.match(mReq.matchCodeFormatted, /^\d{2} · \d{2}$/);

  const pending = mgr1.listPendingMatchRequests(t0 + 200);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].matchCode, mReq.matchCode);
  assert.equal("pollToken" in pending[0], false);

  // Wrong pollToken is strictly rejected with 403 (cannot hijack another phone's approval)
  const hijackPoll = mgr1.pollMatchRequest({
    requestId: mReq.requestId,
    pollToken: "wrong-attacker-poll-token",
    nowMs: t0 + 300,
  });
  assert.equal(hijackPoll.ok, false);
  if (!hijackPoll.ok) {
    assert.equal(hijackPoll.status, 403);
    assert.equal(hijackPoll.error, "invalid_poll_token");
  }

  // Pending poll returns state=pending
  const waitPoll = mgr1.pollMatchRequest({
    requestId: mReq.requestId,
    pollToken: mReq.pollToken,
    nowMs: t0 + 400,
  });
  assert.equal(waitPoll.ok, true);
  if (waitPoll.ok) assert.equal(waitPoll.state, "pending");

  // Desktop approves -> mobile claims deviceToken once, second poll fails
  const approved = mgr1.decideMatchRequest({
    requestId: mReq.requestId,
    decision: "approve",
    nowMs: t0 + 500,
  });
  assert.equal(approved.ok, true);
  assert.equal(mgr1.listPendingMatchRequests(t0 + 600).length, 0);

  const claimed = mgr1.pollMatchRequest({
    requestId: mReq.requestId,
    pollToken: mReq.pollToken,
    nowMs: t0 + 700,
  });
  assert.equal(claimed.ok, true);
  if (!claimed.ok || claimed.state !== "approved") return;
  assert.equal(claimed.device.name, "Pocket Phone");
  assert.equal(claimed.device.authMethod, "approval_match");
  assert.ok(claimed.deviceToken.length >= 32);

  const secondClaim = mgr1.pollMatchRequest({
    requestId: mReq.requestId,
    pollToken: mReq.pollToken,
    nowMs: t0 + 800,
  });
  assert.equal(secondClaim.ok, false);

  // Deny path works cleanly
  const chDeny = mgr1.createChallenge({ nowMs: t0 + 1000 });
  const mDeny = mgr1.requestMatchApproval({
    challengeId: chDeny.challengeId,
    deviceName: "Stranger Device",
    clientKey: "192.168.1.44",
    nowMs: t0 + 1100,
  });
  assert.equal(mDeny.ok, true);
  if (!mDeny.ok) return;
  const denied = mgr1.decideMatchRequest({
    requestId: mDeny.requestId,
    decision: "deny",
    nowMs: t0 + 1200,
  });
  assert.equal(denied.ok, true);
  const pollDenied = mgr1.pollMatchRequest({
    requestId: mDeny.requestId,
    pollToken: mDeny.pollToken,
    nowMs: t0 + 1300,
  });
  assert.equal(pollDenied.ok, false);
  if (!pollDenied.ok) {
    assert.equal(pollDenied.status, 403);
    assert.equal(pollDenied.error, "match_denied");
  }

  // 3. Method C: Remote Connection Key one-time challenge-response + anti-replay + lockout
  const tooShort = mgr1.setAccessKey("1234567");
  assert.equal(tooShort.ok, false);

  const secretKey = "SuperSecretRemoteKey#88";
  const keySaved = mgr1.setAccessKey(secretKey);
  assert.equal(keySaved.ok, true);

  // Verify 0600 file NEVER stores plaintext access key
  const diskRaw = readFileSync(mgr1.getDevicesFilePath(), "utf8");
  assert.equal(diskRaw.includes(secretKey), false);
  assert.ok(diskRaw.includes('"accessKeyVerifier"'));
  if (process.platform !== "win32") {
    assert.equal(statSync(mgr1.getDevicesFilePath()).mode & 0o777, 0o600);
  }

  const chKey = mgr1.createChallenge({ nowMs: t0 + 2000 });
  assert.equal(chKey.hasAccessKey, true);
  assert.ok(chKey.methods.includes("access_key"));

  const proof = computeAccessKeyProof({
    hostId: chKey.hostId,
    accessKey: secretKey,
    challengeId: chKey.challengeId,
    nonce: chKey.nonce,
    deviceName: "Remote Traveler",
  });
  const keyPaired = mgr1.completePairing({
    challengeId: chKey.challengeId,
    proof,
    deviceName: "Remote Traveler",
    clientKey: "203.0.113.10",
    nowMs: t0 + 2100,
  });
  assert.equal(keyPaired.ok, true);
  if (!keyPaired.ok) return;
  assert.equal(keyPaired.device.authMethod, "access_key");

  // Replaying the exact same challengeId + proof MUST fail with 410 challenge_expired
  const replay = mgr1.completePairing({
    challengeId: chKey.challengeId,
    proof,
    deviceName: "Remote Traveler",
    clientKey: "203.0.113.10",
    nowMs: t0 + 2200,
  });
  assert.equal(replay.ok, false);
  if (!replay.ok) {
    assert.equal(replay.status, 410);
    assert.equal(replay.error, "challenge_expired");
  }

  // 5 consecutive wrong proofs trigger 429 cooldown lockout
  for (let i = 1; i <= 5; i += 1) {
    const chBad = mgr1.createChallenge({ nowMs: t0 + 3000 + i * 50 });
    const badProof = computeAccessKeyProof({
      hostId: chBad.hostId,
      accessKey: "WrongKeyAttempt!",
      challengeId: chBad.challengeId,
      nonce: chBad.nonce,
      deviceName: "Attacker",
    });
    const res = mgr1.completePairing({
      challengeId: chBad.challengeId,
      proof: badProof,
      deviceName: "Attacker",
      clientKey: "198.51.100.7",
      nowMs: t0 + 3000 + i * 50 + 10,
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      if (i < 5) {
        assert.equal(res.status, 401);
        assert.equal(res.error, "invalid_key");
        assert.equal(res.remainingAttempts, 5 - i);
      } else {
        assert.equal(res.status, 429);
        assert.equal(res.error, "pairing_locked");
        assert.equal(res.invalidated, true);
      }
    }
  }

  // Clearing access key revokes access_key device while preserving LAN pairing_code & approval_match devices!
  const cleared = mgr1.setAccessKey(null);
  assert.equal(cleared.ok, true);
  assert.equal(
    mgr1.authenticateRequest({
      headers: { authorization: `Bearer ${keyPaired.deviceToken}` },
    }).authenticated,
    false,
  );
  assert.equal(
    mgr1.authenticateRequest({
      headers: { authorization: `Bearer ${lanPaired.deviceToken}` },
    }).authenticated,
    true,
  );
  assert.equal(
    mgr1.authenticateRequest({
      headers: { authorization: `Bearer ${claimed.deviceToken}` },
    }).authenticated,
    true,
  );
});

test("Phase 14 R51+R52 HTTP cross-origin gateway: CORS preflight, Bearer auth, match approval, access key challenge, and CSRF/host-only blocks", async (t) => {
  const tmpDir = mkdtempSync(join(tmpdir(), "unapp-14-http-"));
  const primaryPort = 4351;
  const companionPort = 4352;
  const primaryOrigin = `http://127.0.0.1:${primaryPort}`;
  const companionOrigin = `http://127.0.0.1:${companionPort}`;
  const mobileShellOrigin = "http://127.0.0.1:4399";

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    UNAPP_PORT: String(primaryPort),
    UNAPP_WORKSPACE_DB: join(tmpDir, "workspace.sqlite"),
    UNAPP_RUNTIME_CONFIG: join(tmpDir, "runtime.json"),
    UNAPP_VAULT_DISABLE: "1",
  };
  delete childEnv.UNAPP_ACCESS_TOKEN;
  delete childEnv.UNAPP_BIND_HOST;

  const proc: ChildProcess = spawn(
    process.execPath,
    [
      join(process.cwd(), "node_modules", "vite", "bin", "vite.js"),
      "preview",
      "--host",
      "127.0.0.1",
      "--port",
      String(primaryPort),
      "--strictPort",
    ],
    {
      cwd: process.cwd(),
      env: childEnv,
      stdio: "ignore",
    },
  );

  t.after(async () => {
    if (!proc.killed) {
      proc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      if (!proc.killed) proc.kill("SIGKILL");
    }
    rmSync(tmpDir, { recursive: true, force: true });
  });

  await waitForHttp(`${primaryOrigin}/api/companion/challenge`);

  const desktopHeaders = {
    "Content-Type": "application/json",
    Origin: primaryOrigin,
    "Sec-Fetch-Site": "same-origin",
    "X-Personal-Agent": "1",
  };

  // 1. Desktop enables companion port + sets externalUrl + sets remote connection key
  const setupRes = await fetch(`${primaryOrigin}/api/companion/settings`, {
    method: "PUT",
    headers: desktopHeaders,
    body: JSON.stringify({
      enabled: true,
      port: companionPort,
      externalUrl: "https://unapp.example.com",
      accessKey: "RemoteTunnelKey2026!",
    }),
  });
  assert.equal(setupRes.status, 200);
  const setupData = (await setupRes.json()) as {
    hostId: string;
    hostTag: string;
    hasAccessKey: boolean;
    externalUrl: string;
    addresses: Array<{ kind: string; url: string }>;
  };
  assert.match(setupData.hostTag, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/);
  assert.equal(setupData.hasAccessKey, true);
  assert.equal(setupData.externalUrl, "https://unapp.example.com");
  assert.equal(setupData.addresses[0].kind, "custom");

  // 2. Cross-origin CORS preflight succeeds for workspace/companion APIs but BLOCKS host-only management routes!
  const corsOk = await fetch(`${companionOrigin}/api/workspace/state`, {
    method: "OPTIONS",
    headers: {
      Origin: mobileShellOrigin,
      "Access-Control-Request-Method": "PUT",
      "Access-Control-Request-Headers": "authorization, content-type",
    },
  });
  assert.equal(corsOk.status, 204);
  assert.equal(
    corsOk.headers.get("access-control-allow-origin"),
    mobileShellOrigin,
  );
  assert.ok(
    corsOk.headers
      .get("access-control-allow-headers")
      ?.includes("Authorization"),
  );

  const corsBlockedMgmt = await fetch(
    `${companionOrigin}/api/companion/settings`,
    {
      method: "OPTIONS",
      headers: {
        Origin: mobileShellOrigin,
        "Access-Control-Request-Method": "PUT",
      },
    },
  );
  assert.equal(corsBlockedMgmt.status, 403);
  assert.equal(corsBlockedMgmt.headers.get("access-control-allow-origin"), null);

  // Cross-origin CSRF call directly against desktop primary management route MUST be 403
  const csrfPrimary = await fetch(`${primaryOrigin}/api/companion/match/decide`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://evil.example",
      "Sec-Fetch-Site": "cross-site",
      "X-Personal-Agent": "1",
    },
    body: JSON.stringify({ requestId: "mreq_fake", decision: "approve" }),
  });
  assert.equal(csrfPrimary.status, 403);

  // 3. Cross-origin challenge probe returns host identity + CORS header
  const chRes = await fetch(`${companionOrigin}/api/companion/challenge`, {
    headers: { Origin: mobileShellOrigin },
  });
  assert.equal(chRes.status, 200);
  assert.equal(
    chRes.headers.get("access-control-allow-origin"),
    mobileShellOrigin,
  );
  const chData = (await chRes.json()) as {
    protocol: string;
    hostId: string;
    hostTag: string;
    challengeId: string;
    nonce: string;
    hasAccessKey: boolean;
  };
  assert.equal(chData.protocol, COMPANION_PROTOCOL_VERSION);
  assert.equal(chData.hostTag, setupData.hostTag);
  assert.equal(chData.hasAccessKey, true);

  // 4. Cross-origin access-key challenge-response pair -> Bearer workspace access -> host-only 403
  const proof = computeAccessKeyProof({
    hostId: chData.hostId,
    accessKey: "RemoteTunnelKey2026!",
    challengeId: chData.challengeId,
    nonce: chData.nonce,
    deviceName: "CrossOrigin Phone",
  });
  const pairRes = await fetch(`${companionOrigin}/api/companion/pair`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: mobileShellOrigin,
    },
    body: JSON.stringify({
      challengeId: chData.challengeId,
      proof,
      deviceName: "CrossOrigin Phone",
    }),
  });
  assert.equal(pairRes.status, 200);
  assert.equal(
    pairRes.headers.get("access-control-allow-origin"),
    mobileShellOrigin,
  );
  const pairData = (await pairRes.json()) as {
    ok: boolean;
    deviceToken: string;
    device: { id: string; authMethod: string };
  };
  assert.equal(pairData.ok, true);
  assert.equal(pairData.device.authMethod, "access_key");

  // Cross-origin Bearer GET /api/workspace/state succeeds with CORS headers
  const wsRes = await fetch(
    `${companionOrigin}/api/workspace/state?scope=default&paId=default`,
    {
      headers: {
        Origin: mobileShellOrigin,
        Authorization: `Bearer ${pairData.deviceToken}`,
      },
    },
  );
  assert.equal(wsRes.status, 200);
  assert.equal(
    wsRes.headers.get("access-control-allow-origin"),
    mobileShellOrigin,
  );

  // Remote companion trying to call /api/companion/match/decide on companion port MUST be 403!
  const forgedDecide = await fetch(
    `${companionOrigin}/api/companion/match/decide`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: mobileShellOrigin,
        Authorization: `Bearer ${pairData.deviceToken}`,
      },
      body: JSON.stringify({ requestId: "mreq_fake", decision: "approve" }),
    },
  );
  assert.equal(forgedDecide.status, 403);

  // 5. Cross-origin 4-digit match approval end-to-end over HTTP
  const ch2 = (await (
    await fetch(`${companionOrigin}/api/companion/challenge`, {
      headers: { Origin: mobileShellOrigin },
    })
  ).json()) as { challengeId: string };
  const reqMatchRes = await fetch(
    `${companionOrigin}/api/companion/match/request`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: mobileShellOrigin,
      },
      body: JSON.stringify({
        challengeId: ch2.challengeId,
        deviceName: "Match Phone",
      }),
    },
  );
  assert.equal(reqMatchRes.status, 200);
  const reqMatch = (await reqMatchRes.json()) as {
    requestId: string;
    pollToken: string;
    matchCode: string;
  };
  assert.match(reqMatch.matchCode, /^\d{4}$/);

  // Desktop sees pending match and approves
  const decideRes = await fetch(`${primaryOrigin}/api/companion/match/decide`, {
    method: "POST",
    headers: desktopHeaders,
    body: JSON.stringify({
      requestId: reqMatch.requestId,
      decision: "approve",
    }),
  });
  assert.equal(decideRes.status, 200);

  // Mobile polls and receives its deviceToken
  const pollRes = await fetch(`${companionOrigin}/api/companion/match/poll`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: mobileShellOrigin,
    },
    body: JSON.stringify({
      requestId: reqMatch.requestId,
      pollToken: reqMatch.pollToken,
    }),
  });
  assert.equal(pollRes.status, 200);
  const pollData = (await pollRes.json()) as {
    ok: boolean;
    state: string;
    deviceToken: string;
  };
  assert.equal(pollData.state, "approved");
  assert.ok(pollData.deviceToken.length >= 32);

  // 6. Desktop clearing access key revokes access_key phone -> 401 with CORS header so UI can lock out!
  const clearKeyRes = await fetch(`${primaryOrigin}/api/companion/settings`, {
    method: "PUT",
    headers: desktopHeaders,
    body: JSON.stringify({ clearAccessKey: true }),
  });
  assert.equal(clearKeyRes.status, 200);

  const afterClear = await fetch(
    `${companionOrigin}/api/workspace/state?scope=default&paId=default`,
    {
      headers: {
        Origin: mobileShellOrigin,
        Authorization: `Bearer ${pairData.deviceToken}`,
      },
    },
  );
  assert.equal(afterClear.status, 401);
  assert.equal(
    afterClear.headers.get("access-control-allow-origin"),
    mobileShellOrigin,
  );
});

test("Phase 14 R51 StorageController: resetForHostSwitch(remoteAuthoritative: true) never uploads previous host local data onto an empty remote desktop", async () => {
  const calls: Array<{ method: string; url: string }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    if (url.includes("/api/workspace/status")) {
      return new Response(
        JSON.stringify({ ok: true, available: true, enabled: true }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/api/workspace/state") && method === "GET") {
      return new Response(
        JSON.stringify({
          ok: true,
          exists: false,
          version: 0,
          updatedAt: null,
          workspace: null,
          uiChoices: null,
          datasets: {},
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ ok: true, version: 1 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const ctrl = new StorageController({
    paId: "default",
    scopeId: "default",
    fetchImpl: fakeFetch,
  });
  const env = await ctrl.resetForHostSwitch({
    scopeId: "default",
    remoteAuthoritative: true,
  });

  assert.ok(env);
  assert.equal(env.source, "server");
  assert.equal(env.exists, false);
  assert.ok(env.workspace);
  assert.equal(env.workspace.tasks.length, 0);
  // Crucially: ZERO PUT calls were issued against the empty remote host!
  assert.equal(
    calls.some((c) => c.method === "PUT"),
    false,
  );
});
