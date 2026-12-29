import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  classifyActionPolicy,
  registerExecutionPolicyClassifier,
} from "../bridge/executionPolicy.ts";
import {
  FeishuOpenApiClient,
  IM_CONNECTOR_PLUGINS,
  ImConnectorError,
  LarkMcpRuntimeAdapter,
  OutboundConfirmationGate,
  SlackConnector,
  TelegramConnector,
  buildLarkMcpServerConfig,
  buildSlackMcpServerConfig,
  classifyImConnectorAction,
  createImConnectorsExecutor,
  parseFeishuMessageContent,
  registerImConnectorMcpTools,
  type HttpTransport,
  type HttpTransportRequest,
  type OutboundConfirmationReceipt,
} from "../bridge/im-connectors/index.ts";
import {
  AppleNativeBridge,
  MACOS_AUTOMATION_SETTINGS_URL,
  MACOS_FULL_DISK_ACCESS_URL,
  NATIVE_APP_PLUGINS,
  OSASCRIPT_PATH,
  SHORTCUTS_CLI_PATH,
  appleMessageDateToIso,
  buildCreateMailDraftJxaScript,
  buildIMessageSendJxaScript,
  buildSendMailJxaScript,
  buildShortcutsListCommand,
  buildShortcutsRunCommand,
  classifyNativeAppAction,
  classifyShortcutRisk,
  createNativeAppsExecutor,
  isoToAppleNanoseconds,
  registerNativeAppMcpTools,
  type NativeCommandExecutionInput,
  type NativeCommandRunner,
} from "../bridge/native-apps/index.ts";

// ==================== 1. Feishu / Lark (@larksuiteoapi/lark-mcp + OpenAPI) ====================

test("P1-A Feishu/Lark: @larksuiteoapi/lark-mcp config generator & runtime adapter enforce redaction and confirmation", async () => {
  const cfg = buildLarkMcpServerConfig({
    appId: "cli_test_app",
    appSecret: "super_secret_value",
    domain: "feishu",
    mode: "stdio",
    enableOAuth: true,
  });
  assert.equal(cfg.packageName, "@larksuiteoapi/lark-mcp");
  assert.equal(cfg.license, "MIT");
  assert.equal(cfg.domain, "https://open.feishu.cn");
  assert.equal(cfg.command, "npx");
  assert.ok(cfg.args.includes("@larksuiteoapi/lark-mcp"));
  assert.ok(cfg.args.includes("--oauth"));
  assert.ok(cfg.redactedArgs.includes("***REDACTED***"));
  assert.ok(!cfg.redactedArgs.includes("super_secret_value"));

  const larkHttpCfg = buildLarkMcpServerConfig({
    appId: "cli_intl",
    appSecret: "sec_intl",
    domain: "lark",
    mode: "streamable",
    port: 3456,
  });
  assert.equal(larkHttpCfg.domain, "https://open.larksuite.com");
  assert.equal(larkHttpCfg.endpointUrl, "http://127.0.0.1:3456/mcp");

  // Runtime MCP adapter must block unconfirmed send with zero MCP tool calls
  const calls: Array<{ toolName: string; args: Record<string, unknown> }> = [];
  const gate = new OutboundConfirmationGate();
  const adapter = new LarkMcpRuntimeAdapter(
    {
      callTool: async (toolName, args) => {
        calls.push({ toolName, args });
        return { data: { message_id: "om_mcp_001" } };
      },
    },
    { confirmationGate: gate },
  );

  await adapter.listConversations({ pageSize: 10 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].toolName, "im.v1.chat.list");

  const blocked = await adapter.sendMessage({
    recipientId: "oc_group_1",
    recipientDisplayName: "Product Launch Group",
    text: "Ship v1.2 at 5pm",
  });
  assert.equal(blocked.requiresConfirmation, true);
  assert.equal(blocked.status, "confirmation_required");
  assert.equal(calls.length, 1, "Unconfirmed lark-mcp send must NEVER invoke callTool");

  const confirmed = await adapter.sendMessage({
    recipientId: "oc_group_1",
    recipientDisplayName: "Product Launch Group",
    text: "Ship v1.2 at 5pm (approved)",
    confirmationToken: blocked.confirmationToken,
  });
  assert.equal(confirmed.status, "sent");
  assert.equal(confirmed.requiresConfirmation, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].toolName, "im.v1.message.create");
});

test("P1-A Feishu OpenAPI: tenant_access_token cache, chat list, rich content parsing, search, draft & gated send", async () => {
  const requests: HttpTransportRequest[] = [];
  let tokenFetchCount = 0;

  const mockTransport: HttpTransport = async <T = unknown>(
    req: HttpTransportRequest,
  ) => {
    requests.push(req);
    const url = new URL(req.url);

    if (url.pathname === "/open-apis/auth/v3/tenant_access_token/internal") {
      tokenFetchCount += 1;
      return {
        status: 200,
        ok: true,
        data: { code: 0, tenant_access_token: "t-cached-token", expire: 7200 } as T,
      };
    }
    if (url.pathname === "/open-apis/im/v1/chats") {
      return {
        status: 200,
        ok: true,
        data: {
          code: 0,
          data: {
            items: [
              {
                chat_id: "oc_eng_01",
                name: "Engineering Sync",
                chat_mode: "group",
                user_count: "18",
              },
              {
                chat_id: "oc_dm_alice",
                name: "Alice Chen",
                chat_mode: "p2p",
              },
            ],
            has_more: false,
          },
        } as T,
      };
    }
    if (url.pathname === "/open-apis/im/v1/messages" && req.method === "GET") {
      return {
        status: 200,
        ok: true,
        data: {
          code: 0,
          data: {
            items: [
              {
                message_id: "om_1",
                chat_id: "oc_eng_01",
                msg_type: "text",
                create_time: "1735459200000",
                sender: { id: "ou_alice" },
                body: { content: JSON.stringify({ text: "Q4 release checklist is ready" }) },
              },
              {
                message_id: "om_2",
                chat_id: "oc_eng_01",
                msg_type: "post",
                create_time: "1735459260000",
                sender: { id: "ou_bob" },
                body: {
                  content: JSON.stringify({
                    zh_cn: {
                      title: "发布提醒",
                      content: [
                        [
                          { tag: "at", user_name: "Alice" },
                          { tag: "text", text: " 请查看 " },
                          { tag: "a", text: "文档", href: "https://example.com/doc" },
                        ],
                      ],
                    },
                  }),
                },
              },
            ],
            has_more: false,
          },
        } as T,
      };
    }
    if (url.pathname === "/open-apis/im/v1/messages" && req.method === "POST") {
      return {
        status: 200,
        ok: true,
        data: {
          code: 0,
          data: { message_id: "om_sent_99" },
        } as T,
      };
    }
    throw new Error(`Unexpected mock request: ${req.method} ${req.url}`);
  };

  const gate = new OutboundConfirmationGate();
  const client = new FeishuOpenApiClient({
    appId: "cli_123",
    appSecret: "sec_456",
    transport: mockTransport,
    confirmationGate: gate,
  });

  // 1. List conversations
  const chats = await client.listConversations();
  assert.equal(chats.items.length, 2);
  assert.equal(chats.items[0].chatType, "group");
  assert.equal(chats.items[0].memberCount, 18);
  assert.equal(chats.items[1].chatType, "dm");
  assert.equal(tokenFetchCount, 1);

  // 2. Read history & verify text + post rich-text parsing (reuses cached tenant_access_token)
  const history = await client.getConversationHistory({ chatId: "oc_eng_01" });
  assert.equal(history.items.length, 2);
  assert.equal(history.items[0].text, "Q4 release checklist is ready");
  assert.ok(history.items[1].text.includes("发布提醒"));
  assert.ok(history.items[1].text.includes("@Alice"));
  assert.ok(history.items[1].text.includes("https://example.com/doc"));
  assert.equal(tokenFetchCount, 1, "tenant_access_token should be cached");

  // 3. Search messages via history scan fallback
  const found = await client.searchMessages({ query: "checklist", chatId: "oc_eng_01" });
  assert.equal(found.searchStrategy, "history_scan");
  assert.equal(found.items.length, 1);
  assert.equal(found.items[0].id, "om_1");

  // 4. Local-only draft creates ZERO HTTP requests
  const reqBeforeDraft = requests.length;
  const draft = client.draftMessage({
    recipientId: "oc_eng_01",
    recipientDisplayName: "Engineering Sync",
    title: "Release Note",
    text: "All tests green.",
  });
  assert.equal(draft.status, "draft_created");
  assert.equal(draft.requiresConfirmation, false);
  assert.equal(requests.length, reqBeforeDraft);

  // 5. Unconfirmed send MUST be blocked with zero HTTP calls
  const reqBeforeSend = requests.length;
  const intercepted = await client.sendMessage({
    recipientId: "oc_eng_01",
    recipientDisplayName: "Engineering Sync",
    channelOrThreadName: "Engineering Sync",
    title: "Release Note",
    text: "All tests green.",
  });
  assert.equal(intercepted.status, "confirmation_required");
  assert.equal(intercepted.requiresConfirmation, true);
  assert.equal(intercepted.platform, "feishu");
  assert.equal(intercepted.recipientId, "oc_eng_01");
  assert.equal(intercepted.recipientDisplayName, "Engineering Sync");
  assert.equal(intercepted.channelOrThreadName, "Engineering Sync");
  assert.ok(intercepted.draftContent.includes("All tests green."));
  assert.equal(intercepted.actionConfirmCard.riskLevel, "high");
  assert.equal(requests.length, reqBeforeSend, "Zero HTTP requests before confirmation");

  // 6. Confirmed send with issued token succeeds and delivers rich-text post payload
  const sent = await client.sendMessage({
    recipientId: "oc_eng_01",
    recipientDisplayName: "Engineering Sync",
    channelOrThreadName: "Engineering Sync",
    title: "Release Note",
    text: "All tests green & verified.",
    confirmationToken: intercepted.confirmationToken,
  });
  assert.equal(sent.status, "sent");
  assert.equal(sent.requiresConfirmation, false);
  assert.equal(sent.messageId, "om_sent_99");
  assert.equal(requests.length, reqBeforeSend + 1);
  const lastPost = requests[requests.length - 1];
  assert.ok(lastPost.url.includes("receive_id_type=chat_id"));
  const sentBody = JSON.parse(lastPost.body ?? "{}") as Record<string, unknown>;
  assert.equal(sentBody.msg_type, "post");
  assert.equal(sentBody.receive_id, "oc_eng_01");

  // Extra parsing coverage for interactive/file/image
  assert.ok(
    parseFeishuMessageContent(
      "interactive",
      JSON.stringify({
        header: { title: { content: "Alert" } },
        elements: [{ text: { content: "CPU > 90%" } }],
      }),
    ).includes("CPU > 90%"),
  );
  assert.equal(
    parseFeishuMessageContent("file", JSON.stringify({ file_name: "spec.pdf" })),
    "[File: spec.pdf]",
  );
  assert.equal(parseFeishuMessageContent("image", JSON.stringify({})), "[Image]");

  // Native user_access_token search/v2/message + replyToMessageId path
  const userReqs: HttpTransportRequest[] = [];
  const userClient = new FeishuOpenApiClient({
    userAccessToken: "u-direct-user-token",
    confirmationGate: new OutboundConfirmationGate(),
    transport: async <T = unknown>(req: HttpTransportRequest) => {
      userReqs.push(req);
      const url = new URL(req.url);
      if (url.pathname === "/open-apis/search/v2/message") {
        return {
          status: 200,
          ok: true,
          data: { code: 0, data: { items: ["om_hit_1"], has_more: false } } as T,
        };
      }
      if (url.pathname === "/open-apis/im/v1/messages/om_hit_1") {
        return {
          status: 200,
          ok: true,
          data: {
            code: 0,
            data: {
              items: [
                {
                  message_id: "om_hit_1",
                  chat_id: "oc_eng_01",
                  msg_type: "text",
                  create_time: "1735459200000",
                  sender: { id: "ou_lead" },
                  body: { content: JSON.stringify({ text: "Budget approved for Q1" }) },
                },
              ],
            },
          } as T,
        };
      }
      if (url.pathname === "/open-apis/im/v1/messages/om_hit_1/reply") {
        return {
          status: 200,
          ok: true,
          data: { code: 0, data: { message_id: "om_reply_1", thread_id: "omt_1" } } as T,
        };
      }
      throw new Error(`Unexpected userClient URL: ${req.url}`);
    },
  });

  const nativeSearch = await userClient.searchMessages({ query: "Budget" });
  assert.equal(nativeSearch.searchStrategy, "native_api");
  assert.equal(nativeSearch.items.length, 1);
  assert.equal(nativeSearch.items[0].text, "Budget approved for Q1");
  assert.equal(userReqs[0].headers?.Authorization, "Bearer u-direct-user-token");

  const replyBlocked = await userClient.sendMessage({
    recipientId: "oc_eng_01",
    recipientDisplayName: "Engineering Sync",
    replyToMessageId: "om_hit_1",
    text: "Received, kicking off today.",
  });
  assert.equal(replyBlocked.status, "confirmation_required");
  if (replyBlocked.status === "confirmation_required") {
    const replySent = await userClient.sendMessage({
      recipientId: "oc_eng_01",
      recipientDisplayName: "Engineering Sync",
      replyToMessageId: "om_hit_1",
      text: "Received, kicking off today.",
      confirmationToken: replyBlocked.confirmationToken,
    });
    assert.equal(replySent.status, "sent");
    assert.equal(replySent.threadId, "omt_1");
  }
});

// ==================== 2. Slack Connector ====================

test("P1-A Slack: MCP config, channels, search (native + fallback), thread context & confirmation-gated reply", async () => {
  const mcpCfg = buildSlackMcpServerConfig({
    botToken: "xoxb-secret-token",
    teamId: "T123",
  });
  assert.equal(mcpCfg.packageName, "@modelcontextprotocol/server-slack");
  assert.equal(mcpCfg.redactedEnv.SLACK_BOT_TOKEN, "***REDACTED***");

  const requests: HttpTransportRequest[] = [];
  const mockTransport: HttpTransport = async <T = unknown>(
    req: HttpTransportRequest,
  ) => {
    requests.push(req);
    const url = new URL(req.url);
    if (url.pathname.endsWith("/conversations.list")) {
      return {
        status: 200,
        ok: true,
        data: {
          ok: true,
          channels: [
            { id: "C001", name: "general", is_channel: true, num_members: 42 },
            { id: "D002", user: "U_ALICE", is_im: true },
          ],
          response_metadata: { next_cursor: "" },
        } as T,
      };
    }
    if (url.pathname.endsWith("/search.messages")) {
      return {
        status: 200,
        ok: true,
        data: {
          ok: true,
          messages: {
            total: 1,
            matches: [
              {
                ts: "1735459200.000100",
                user: "U_BOB",
                text: "Deployment window confirmed for Friday",
                channel: { id: "C001", name: "general" },
              },
            ],
          },
        } as T,
      };
    }
    if (url.pathname.endsWith("/conversations.history")) {
      return {
        status: 200,
        ok: true,
        data: {
          ok: true,
          messages: [
            {
              ts: "1735459200.000100",
              thread_ts: "1735459200.000100",
              reply_count: 2,
              user: "U_BOB",
              text: "Deployment window confirmed for Friday",
            },
          ],
          has_more: false,
        } as T,
      };
    }
    if (url.pathname.endsWith("/conversations.replies")) {
      return {
        status: 200,
        ok: true,
        data: {
          ok: true,
          messages: [
            {
              ts: "1735459200.000100",
              thread_ts: "1735459200.000100",
              user: "U_BOB",
              text: "Deployment window confirmed for Friday",
            },
            {
              ts: "1735459260.000200",
              thread_ts: "1735459200.000100",
              user: "U_ALICE",
              text: "Got it, QA sign-off done.",
            },
          ],
          has_more: false,
        } as T,
      };
    }
    if (url.pathname.endsWith("/chat.postMessage")) {
      return {
        status: 200,
        ok: true,
        data: { ok: true, ts: "1735459300.000300", channel: "C001" } as T,
      };
    }
    throw new Error(`Unexpected Slack URL: ${req.url}`);
  };

  const gate = new OutboundConfirmationGate();
  const slack = new SlackConnector({
    botToken: "xoxb-123",
    userToken: "xoxp-456",
    transport: mockTransport,
    confirmationGate: gate,
  });

  const channels = await slack.listChannels();
  assert.equal(channels.items.length, 2);
  assert.equal(channels.items[0].name, "general");
  assert.equal(channels.items[1].chatType, "dm");

  const search = await slack.searchMessages({ query: "Deployment" });
  assert.equal(search.searchStrategy, "native_api");
  assert.equal(search.items.length, 1);

  const thread = await slack.getThreadReplies({
    channelId: "C001",
    channelName: "#general",
    threadTs: "1735459200.000100",
  });
  assert.equal(thread.threadId, "1735459200.000100");
  assert.equal(thread.items.length, 2);

  // Bot-only fallback scan when no userToken is set
  const botOnlySlack = new SlackConnector({
    botToken: "xoxb-123",
    transport: mockTransport,
    confirmationGate: gate,
  });
  const scanSearch = await botOnlySlack.searchMessages({
    query: "Friday",
    channelId: "C001",
  });
  assert.equal(scanSearch.searchStrategy, "history_scan");
  assert.equal(scanSearch.items.length, 1);

  // Unconfirmed thread reply -> strictly blocked, 0 network requests
  const reqCount = requests.length;
  const blocked = await slack.sendMessage({
    channelId: "C001",
    channelName: "#general",
    threadTs: "1735459200.000100",
    text: "Thanks team, proceeding now.",
  });
  assert.equal(blocked.status, "confirmation_required");
  assert.equal(blocked.requiresConfirmation, true);
  assert.equal(blocked.platform, "slack");
  assert.equal(blocked.recipientId, "C001");
  assert.ok(blocked.channelOrThreadName.includes("1735459200.000100"));
  assert.equal(requests.length, reqCount);

  // Confirmed thread reply -> succeeds with thread_ts
  const sent = await slack.sendMessage({
    channelId: "C001",
    channelName: "#general",
    threadTs: "1735459200.000100",
    text: "Thanks team, proceeding now.",
    confirmationToken: blocked.confirmationToken,
  });
  assert.equal(sent.status, "sent");
  assert.equal(sent.messageId, "1735459300.000300");
  assert.equal(sent.threadId, "1735459200.000100");
  const lastBody = JSON.parse(requests[requests.length - 1].body ?? "{}") as Record<
    string,
    unknown
  >;
  assert.equal(lastBody.thread_ts, "1735459200.000100");
});

// ==================== 3. Telegram Connector ====================

test("P1-A Telegram: authorized message index, getUpdates sync, unverified chatId block & gated send", async () => {
  const requests: HttpTransportRequest[] = [];
  const mockTransport: HttpTransport = async <T = unknown>(
    req: HttpTransportRequest,
  ) => {
    requests.push(req);
    const url = new URL(req.url);
    if (url.pathname.endsWith("/getUpdates")) {
      return {
        status: 200,
        ok: true,
        data: {
          ok: true,
          result: [
            {
              update_id: 101,
              message: {
                message_id: 501,
                date: 1735459200,
                chat: { id: 888001, type: "private", first_name: "Lihuan", username: "lihuan" },
                from: { id: 888001, first_name: "Lihuan", username: "lihuan" },
                text: "Remind me about flight SQ833 tomorrow",
              },
            },
            {
              update_id: 102,
              message: {
                message_id: 502,
                date: 1735459260,
                chat: { id: 999999, type: "private", first_name: "Stranger" },
                from: { id: 999999, first_name: "Stranger" },
                text: "Spam from unauthorized chat",
              },
            },
          ],
        } as T,
      };
    }
    if (url.pathname.endsWith("/sendMessage")) {
      return {
        status: 200,
        ok: true,
        data: {
          ok: true,
          result: {
            message_id: 777,
            chat: { id: 888001, type: "private" },
            text: "Flight SQ833 departs at 09:40",
          },
        } as T,
      };
    }
    throw new Error(`Unexpected Telegram URL: ${req.url}`);
  };

  const gate = new OutboundConfirmationGate();
  const tg = new TelegramConnector({
    botToken: "123456:TEST_TOKEN",
    authorizedChatIds: ["888001"],
    transport: mockTransport,
    confirmationGate: gate,
  });

  const synced = await tg.syncUpdates();
  assert.equal(synced.fetchedCount, 2);
  assert.equal(synced.ingestedCount, 1);
  assert.equal(synced.skippedUnauthorized, 1);
  assert.equal(synced.lastUpdateId, 102);

  const search = await tg.searchMessages({ query: "SQ833" });
  assert.equal(search.searchStrategy, "local_index");
  assert.equal(search.items.length, 1);
  assert.equal(search.items[0].conversationId, "888001");

  // Unverified chatId MUST fail immediately with unverified_chat_id
  await assert.rejects(
    () =>
      tg.sendMessage({
        chatId: "999999",
        text: "Should never send",
        confirmed: true,
      }),
    (err: unknown) =>
      err instanceof ImConnectorError && err.code === "unverified_chat_id",
  );

  // Authorized chatId without confirmation -> returns confirmation receipt, 0 sendMessage calls
  const reqCount = requests.length;
  const blocked = await tg.sendMessage({
    chatId: "888001",
    text: "Flight SQ833 departs at 09:40",
  });
  assert.equal(blocked.status, "confirmation_required");
  assert.equal(blocked.requiresConfirmation, true);
  assert.equal(blocked.recipientId, "888001");
  assert.equal(blocked.recipientDisplayName, "Lihuan");
  assert.equal(requests.length, reqCount);

  // Confirmed send succeeds
  const sent = await tg.sendMessage({
    chatId: "888001",
    text: "Flight SQ833 departs at 09:40",
    confirmationToken: blocked.confirmationToken,
  });
  assert.equal(sent.status, "sent");
  assert.equal(sent.messageId, "777");
});

// ==================== 4. Recipient Guard & Confirmation Token Security ====================

test("P1-A Recipient Guard: prevents recipient substitution, token replay, expiry, and warns on ambiguous names", () => {
  let fakeNow = 1_700_000_000_000;
  const gate = new OutboundConfirmationGate({
    ttlMs: 5_000,
    strictTokenRequired: true,
    now: () => fakeNow,
  });

  const first = gate.evaluate({
    platform: "feishu",
    action: "send_message",
    recipientId: "ou_zhang_finance",
    recipientDisplayName: "张伟",
    channelOrThreadName: "张伟 (财务部)",
    draftContent: "报销单已提交",
    candidateRecipients: [
      { id: "ou_zhang_finance", displayName: "张伟", hint: "财务部" },
      { id: "ou_zhang_sales", displayName: "张伟", hint: "销售部" },
    ],
  });
  assert.equal(first.allowed, false);
  const receipt: OutboundConfirmationReceipt = first.receipt;
  assert.equal(receipt.requiresConfirmation, true);
  assert.equal(receipt.ambiguousRecipients?.length, 2);
  assert.ok(receipt.warnings.some((w) => w.includes("Multiple contacts/channels")));

  // In strictTokenRequired mode, bare confirmed: true without token is STILL intercepted
  const bareConfirmed = gate.evaluate({
    platform: "feishu",
    action: "send_message",
    recipientId: "ou_zhang_finance",
    recipientDisplayName: "张伟",
    channelOrThreadName: "张伟 (财务部)",
    draftContent: "报销单已提交",
    confirmed: true,
  });
  assert.equal(bareConfirmed.allowed, false);

  // Attempting to reuse token for a DIFFERENT recipientId MUST throw recipient_mismatch
  assert.throws(
    () =>
      gate.evaluate({
        platform: "feishu",
        action: "send_message",
        recipientId: "ou_zhang_sales",
        recipientDisplayName: "张伟",
        channelOrThreadName: "张伟 (销售部)",
        draftContent: "报销单已提交",
        confirmationToken: receipt.confirmationToken,
      }),
    (err: unknown) =>
      err instanceof ImConnectorError && err.code === "recipient_mismatch",
  );

  // Valid token for original recipient succeeds once
  const approved = gate.evaluate({
    platform: "feishu",
    action: "send_message",
    recipientId: "ou_zhang_finance",
    recipientDisplayName: "张伟",
    channelOrThreadName: "张伟 (财务部)",
    draftContent: "报销单已提交（附发票）",
    confirmationToken: receipt.confirmationToken,
  });
  assert.equal(approved.allowed, true);
  assert.equal(approved.finalDraftContent, "报销单已提交（附发票）");

  // Replaying same token a second time MUST throw confirmation_invalid
  assert.throws(
    () =>
      gate.evaluate({
        platform: "feishu",
        action: "send_message",
        recipientId: "ou_zhang_finance",
        recipientDisplayName: "张伟",
        channelOrThreadName: "张伟 (财务部)",
        draftContent: "报销单已提交",
        confirmationToken: receipt.confirmationToken,
      }),
    (err: unknown) =>
      err instanceof ImConnectorError && err.code === "confirmation_invalid",
  );

  // Expiry check
  const expiring = gate.evaluate({
    platform: "slack",
    action: "send_message",
    recipientId: "C1",
    recipientDisplayName: "#ops",
    draftContent: "Hello",
  });
  assert.equal(expiring.allowed, false);
  fakeNow += 10_000;
  assert.throws(
    () =>
      gate.evaluate({
        platform: "slack",
        action: "send_message",
        recipientId: "C1",
        recipientDisplayName: "#ops",
        draftContent: "Hello",
        confirmationToken: expiring.receipt.confirmationToken,
      }),
    (err: unknown) =>
      err instanceof ImConnectorError &&
      (err.code === "confirmation_expired" || err.code === "confirmation_invalid"),
  );
});

// ==================== 5. macOS Native Apps: Cross-Platform Degradation ====================

test("P1-A AppleNativeBridge: gracefully returns platform_not_supported on non-macOS without crashing or spawning", async () => {
  let spawnedCount = 0;
  const neverRun: NativeCommandRunner = async () => {
    spawnedCount += 1;
    return { stdout: "", stderr: "", exitCode: 0 };
  };

  for (const plat of ["win32", "linux"] as const) {
    const bridge = new AppleNativeBridge({
      platform: plat,
      runner: neverRun,
    });

    const caps = bridge.probeCapabilities();
    assert.equal(caps.supported, false);
    assert.equal(caps.status, "platform_not_supported");

    const results = await Promise.all([
      Promise.resolve(bridge.imessage.probeAccess()),
      Promise.resolve(bridge.imessage.searchMessages({ query: "hi" })),
      bridge.imessage.sendMessage({ recipient: "+15551234", text: "hi", confirmed: true }),
      bridge.productivity.searchNotes({ query: "meeting" }),
      bridge.productivity.createNote({ title: "T", body: "B" }),
      bridge.productivity.listReminders(),
      bridge.productivity.createReminder({ title: "Call" }),
      bridge.productivity.listCalendarEvents({ days: 7 }),
      bridge.productivity.searchMail({ query: "invoice" }),
      bridge.productivity.createMailDraft({ to: "a@b.com", subject: "Hi", body: "Body" }),
      bridge.productivity.sendMail({ to: "a@b.com", subject: "Hi", body: "Body", confirmed: true }),
      bridge.shortcuts.listShortcuts(),
      bridge.shortcuts.runShortcut({ name: "My Shortcut", confirmed: true }),
    ]);

    for (const r of results) {
      assert.equal(r.ok, false);
      assert.equal(r.status, "platform_not_supported");
    }
  }
  assert.equal(spawnedCount, 0, "Non-macOS must never spawn macOS binaries");
});

// ==================== 6. macOS iMessage: Full Disk Access Guide, Real Read-Only SQLite & Gated Send ====================

test("P1-A Apple iMessage: friendly Full Disk Access guide, real temp read-only SQLite query & confirmation-gated JXA send", async () => {
  // 1. Missing Full Disk Access returns structured guidance (never cryptic error)
  const deniedBridge = new AppleNativeBridge({
    platform: "darwin",
    iMessageDbPath: "/Users/mock/Library/Messages/chat.db",
    accessCheck: () => {
      const e = new Error("EPERM: operation not permitted") as NodeJS.ErrnoException;
      e.code = "EPERM";
      throw e;
    },
  });
  const deniedProbe = deniedBridge.imessage.probeAccess();
  assert.equal(deniedProbe.ok, false);
  assert.equal(deniedProbe.status, "permission_required");
  if (deniedProbe.status === "permission_required") {
    assert.equal(deniedProbe.permission, "full_disk_access");
    assert.equal(deniedProbe.settingsUrl, MACOS_FULL_DISK_ACCESS_URL);
    assert.ok(deniedProbe.messageZh.includes("完全磁盘访问权限"));
    assert.ok(deniedProbe.stepsZh.length >= 2);
  }

  // 2. Real temporary SQLite fixture replicating Apple Messages chat.db schema
  const dir = mkdtempSync(join(tmpdir(), "unapp-p1a-chatdb-"));
  const dbPath = join(dir, "chat.db");
  try {
    const setupDb = new DatabaseSync(dbPath);
    setupDb.exec(`
      CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
      CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, chat_identifier TEXT, display_name TEXT);
      CREATE TABLE message (ROWID INTEGER PRIMARY KEY, guid TEXT, text TEXT, handle_id INTEGER, is_from_me INTEGER, date INTEGER, service TEXT);
      CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    `);
    const recentNs = isoToAppleNanoseconds(Date.UTC(2026, 11, 28, 10, 30, 0));
    setupDb
      .prepare("INSERT INTO handle (ROWID, id) VALUES (?, ?)")
      .run(1, "+8613800138000");
    setupDb
      .prepare("INSERT INTO chat (ROWID, chat_identifier, display_name) VALUES (?, ?, ?)")
      .run(1, "+8613800138000", "Mom");
    setupDb
      .prepare(
        "INSERT INTO message (ROWID, guid, text, handle_id, is_from_me, date, service) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(10, "guid-10", "Dinner at 7pm tonight?", 1, 0, recentNs, "iMessage");
    setupDb
      .prepare(
        "INSERT INTO message (ROWID, guid, text, handle_id, is_from_me, date, service) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(11, "guid-11", "See you then!", 1, 1, recentNs + 60_000_000_000n, "iMessage");
    setupDb
      .prepare("INSERT INTO chat_message_join (chat_id, message_id) VALUES (?, ?)")
      .run(1, 10);
    setupDb
      .prepare("INSERT INTO chat_message_join (chat_id, message_id) VALUES (?, ?)")
      .run(1, 11);
    setupDb.close();

    const executedCmds: NativeCommandExecutionInput[] = [];
    const gate = new OutboundConfirmationGate();
    const bridge = new AppleNativeBridge({
      platform: "darwin",
      iMessageDbPath: dbPath,
      confirmationGate: gate,
      runner: async (cmd) => {
        executedCmds.push(cmd);
        return {
          stdout: JSON.stringify({
            sent: true,
            recipient: "+8613800138000",
            service: "iMessage",
          }),
          stderr: "",
          exitCode: 0,
        };
      },
    });

    const probe = bridge.imessage.probeAccess();
    assert.equal(probe.ok, true);
    if (probe.ok) assert.equal(probe.messageCount, 2);

    const search = bridge.imessage.searchMessages({
      contact: "Mom",
      query: "Dinner",
    });
    assert.equal(search.ok, true);
    if (search.ok) {
      assert.equal(search.items.length, 1);
      assert.equal(search.items[0].text, "Dinner at 7pm tonight?");
      assert.equal(search.items[0].chatDisplayName, "Mom");
      assert.equal(search.items[0].date, "2026-12-28T10:30:00.000Z");
    }

    // Apple timestamp conversion check (both ns & legacy sec)
    assert.equal(appleMessageDateToIso(recentNs), "2026-12-28T10:30:00.000Z");
    assert.equal(
      appleMessageDateToIso(Number(recentNs / 1_000_000_000n)),
      "2026-12-28T10:30:00.000Z",
    );

    // Unconfirmed iMessage send MUST be blocked (0 osascript calls)
    const blocked = await bridge.imessage.sendMessage({
      recipient: "+8613800138000",
      recipientDisplayName: "Mom",
      text: "On my way! $(whoami) `ls`",
    });
    assert.equal(blocked.status, "confirmation_required");
    assert.equal(executedCmds.length, 0);

    if (blocked.status === "confirmation_required") {
      const sent = await bridge.imessage.sendMessage({
        recipient: "+8613800138000",
        recipientDisplayName: "Mom",
        text: "On my way! $(whoami) `ls`",
        confirmationToken: blocked.confirmationToken,
      });
      assert.equal(sent.status, "sent");
      assert.equal(executedCmds.length, 1);
      assert.equal(executedCmds[0].command, OSASCRIPT_PATH);
      assert.deepEqual(executedCmds[0].args.slice(0, 3), ["-l", "JavaScript", "-e"]);
      const stdinPayload = JSON.parse(executedCmds[0].stdin ?? "{}") as Record<
        string,
        unknown
      >;
      assert.equal(stdinPayload.recipient, "+8613800138000");
      assert.equal(stdinPayload.text, "On my way! $(whoami) `ls`");
      assert.ok(buildIMessageSendJxaScript().includes("readStdinPayload"));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ==================== 7. macOS Notes / Reminders / Calendar / Mail & Shortcuts ====================

test("P1-A Apple Productivity & Shortcuts: JXA payloads, Automation -1743 guide, local Mail draft vs gated send & Shortcuts confirmation", async () => {
  const executed: NativeCommandExecutionInput[] = [];
  const gate = new OutboundConfirmationGate();

  const mockRunner: NativeCommandRunner = async (cmd) => {
    executed.push(cmd);
    if (cmd.command === SHORTCUTS_CLI_PATH) {
      if (cmd.args[0] === "list") {
        return {
          stdout: [
            "Get Battery Level (1111-2222-3333)",
            "Send Daily Report to Slack (4444-5555-6666)",
            "Morning Workspace Setup (7777-8888-9999)",
          ].join("\n"),
          stderr: "",
          exitCode: 0,
        };
      }
      return { stdout: "Battery: 92%", stderr: "", exitCode: 0 };
    }

    const script = cmd.args[3] ?? "";
    const payload = JSON.parse(cmd.stdin ?? "{}") as Record<string, unknown>;
    if (script.includes('Application("Notes")') && script.includes("notes.push")) {
      return {
        stdout: JSON.stringify({
          id: "note-1",
          title: payload.title,
          folder: "Notes",
          snippet: payload.body,
        }),
        stderr: "",
        exitCode: 0,
      };
    }
    if (script.includes('Application("Notes")')) {
      return {
        stdout: JSON.stringify({
          items: [{ id: "note-1", title: "Architecture", folder: "Notes", snippet: "L1 connectors" }],
        }),
        stderr: "",
        exitCode: 0,
      };
    }
    if (script.includes('Application("Reminders")') && script.includes("reminders.push")) {
      return {
        stdout: JSON.stringify({
          id: "rem-1",
          listName: "Work",
          title: payload.title,
          completed: false,
          dueDate: payload.dueDate,
        }),
        stderr: "",
        exitCode: 0,
      };
    }
    if (script.includes('Application("Calendar")')) {
      return {
        stdout: JSON.stringify({
          days: payload.days,
          items: [
            {
              id: "evt-1",
              calendar: "Work",
              title: "Design Review",
              start: "2026-12-30T09:00:00.000Z",
              end: "2026-12-30T10:00:00.000Z",
            },
          ],
        }),
        stderr: "",
        exitCode: 0,
      };
    }
    if (script.includes("msg.send()")) {
      return { stdout: JSON.stringify({ sent: true }), stderr: "", exitCode: 0 };
    }
    if (script.includes("visible: true")) {
      return {
        stdout: JSON.stringify({ created: true, openedInMailApp: true }),
        stderr: "",
        exitCode: 0,
      };
    }
    return { stdout: JSON.stringify({ items: [] }), stderr: "", exitCode: 0 };
  };

  const bridge = new AppleNativeBridge({
    platform: "darwin",
    runner: mockRunner,
    confirmationGate: gate,
    trustedSafeShortcuts: ["Get Battery Level"],
  });

  // Notes & Reminders & Calendar
  const notes = await bridge.productivity.searchNotes({ query: "Architecture" });
  assert.equal(notes.ok, true);
  if (notes.ok) assert.equal(notes.items[0].title, "Architecture");

  const createdNote = await bridge.productivity.createNote({
    title: "Meeting Notes",
    body: "Line 1\nLine 2",
  });
  assert.equal(createdNote.ok, true);

  const badRem = await bridge.productivity.createReminder({
    title: "Pay bill",
    dueDate: "not-a-date",
  });
  assert.equal(badRem.ok, false);
  assert.equal(badRem.status, "invalid_input");

  const okRem = await bridge.productivity.createReminder({
    title: "Pay bill",
    dueDate: "2026-12-31T10:00:00Z",
  });
  assert.equal(okRem.ok, true);
  if (okRem.ok) assert.equal(okRem.reminder.dueDate, "2026-12-31T10:00:00.000Z");

  const events = await bridge.productivity.listCalendarEvents({ days: 7 });
  assert.equal(events.ok, true);
  if (events.ok) assert.equal(events.items[0].title, "Design Review");

  // Local Mail draft runs directly WITHOUT confirmation and JXA script NEVER calls msg.send()
  assert.ok(!buildCreateMailDraftJxaScript().includes("msg.send()"));
  assert.ok(buildSendMailJxaScript().includes("msg.send()"));
  const mailDraft = await bridge.productivity.createMailDraft({
    to: "boss@example.com",
    subject: "Weekly Update",
    body: "Draft body",
  });
  assert.equal(mailDraft.ok, true);
  if (mailDraft.ok) {
    assert.equal(mailDraft.status, "draft_created");
    assert.equal(mailDraft.requiresConfirmation, false);
  }

  // Direct Mail send MUST be intercepted before spawning osascript
  const execBeforeMail = executed.length;
  const mailBlocked = await bridge.productivity.sendMail({
    to: "boss@example.com",
    toDisplayName: "VP Engineering",
    subject: "Weekly Update",
    body: "Final report attached.",
  });
  assert.equal(mailBlocked.status, "confirmation_required");
  assert.equal(executed.length, execBeforeMail, "Unconfirmed sendMail must not invoke osascript");

  if (mailBlocked.status === "confirmation_required") {
    const mailSent = await bridge.productivity.sendMail({
      to: "boss@example.com",
      toDisplayName: "VP Engineering",
      subject: "Weekly Update (Final)",
      body: "Final report attached.",
      confirmationToken: mailBlocked.confirmationToken,
    });
    assert.equal(mailSent.status, "sent");
    assert.equal(executed.length, execBeforeMail + 1);
  }

  // Automation -1743 permission denial guidance
  const permDeniedBridge = new AppleNativeBridge({
    platform: "darwin",
    runner: async () => ({
      stdout: "",
      stderr: "execution error: Not authorized to send Apple events to Calendar. (-1743)",
      exitCode: 1,
    }),
  });
  const permRes = await permDeniedBridge.productivity.listCalendarEvents();
  assert.equal(permRes.ok, false);
  assert.equal(permRes.status, "permission_required");
  if (permRes.status === "permission_required") {
    assert.equal(permRes.permission, "automation");
    assert.equal(permRes.settingsUrl, MACOS_AUTOMATION_SETTINGS_URL);
    assert.equal(permRes.targetApp, "Calendar");
  }

  // Shortcuts: list, risk classification, CLI arg construction, injection guard, confirmation gate
  assert.deepEqual(
    buildShortcutsListCommand({ folder: "Work", showIdentifiers: true }).args,
    ["list", "--folder-name", "Work", "--show-identifiers"],
  );
  assert.deepEqual(
    buildShortcutsRunCommand({ name: "My Flow", inputText: "hello" }).args,
    ["run", "My Flow", "--input-path", "-"],
  );

  const shortcutsList = await bridge.shortcuts.listShortcuts({ showIdentifiers: true });
  assert.equal(shortcutsList.ok, true);
  if (shortcutsList.ok) {
    assert.equal(shortcutsList.items.length, 3);
    assert.equal(shortcutsList.items[0].riskLevel, "known_safe_readonly");
    assert.equal(shortcutsList.items[0].requiresConfirmation, false);
    assert.equal(shortcutsList.items[1].riskLevel, "high_risk_outbound");
    assert.equal(shortcutsList.items[1].requiresConfirmation, true);
    assert.equal(shortcutsList.items[2].riskLevel, "unknown_shortcut");
    assert.equal(shortcutsList.items[2].requiresConfirmation, true);
  }

  // Option injection guard
  const injectedShortcut = await bridge.shortcuts.runShortcut({ name: "--help" });
  assert.equal(injectedShortcut.ok, false);
  assert.equal(injectedShortcut.status, "invalid_input");

  // Trusted safe read-only shortcut runs directly
  const safeRun = await bridge.shortcuts.runShortcut({ name: "Get Battery Level" });
  assert.equal(safeRun.ok, true);
  if (safeRun.ok) assert.equal(safeRun.output, "Battery: 92%");

  // High-risk outbound shortcut AND unknown shortcut MUST require confirmation
  const execBeforeShortcuts = executed.length;
  const highRiskBlocked = await bridge.shortcuts.runShortcut({
    name: "Send Daily Report to Slack",
    inputText: "All metrics green",
  });
  assert.equal(highRiskBlocked.status, "confirmation_required");

  const unknownBlocked = await bridge.shortcuts.runShortcut({
    name: "Morning Workspace Setup",
  });
  assert.equal(unknownBlocked.status, "confirmation_required");
  assert.equal(
    executed.length,
    execBeforeShortcuts,
    "Blocked shortcuts must NEVER spawn /usr/bin/shortcuts",
  );

  // Confirming the high-risk shortcut executes cleanly
  if (highRiskBlocked.status === "confirmation_required") {
    const highRiskApproved = await bridge.shortcuts.runShortcut({
      name: "Send Daily Report to Slack",
      inputText: "All metrics green",
      confirmationToken: highRiskBlocked.confirmationToken,
    });
    assert.equal(highRiskApproved.ok, true);
    assert.equal(executed.length, execBeforeShortcuts + 1);
  }

  // Chinese outbound shortcut keywords also flagged high risk
  assert.equal(classifyShortcutRisk("群发飞书日报").riskLevel, "high_risk_outbound");
});

// ==================== 8. Plugin Descriptors, Execution Policy & MCP Server Integration ====================

test("P1-A Registry: plugin descriptors, 3-tier execution policy integration, unified executors & MCP tool registration", async () => {
  // Descriptors cover all 3 IM connectors + 3 native app packs, all MIT
  assert.deepEqual(
    IM_CONNECTOR_PLUGINS.map((p) => p.id),
    ["feishu-lark-connector", "slack-connector", "telegram-connector"],
  );
  assert.deepEqual(
    NATIVE_APP_PLUGINS.map((p) => p.id),
    ["apple-imessage", "apple-productivity", "apple-shortcuts"],
  );
  for (const p of [...IM_CONNECTOR_PLUGINS, ...NATIVE_APP_PLUGINS]) {
    assert.equal(p.license, "MIT");
    assert.ok(p.nameZh.length > 0 && p.descriptionZh.length > 0);
  }

  // Execution Policy integration with bridge/executionPolicy.ts
  const unregisterIm = registerExecutionPolicyClassifier(classifyImConnectorAction);
  const unregisterNative = registerExecutionPolicyClassifier(classifyNativeAppAction);
  try {
    // Tier 0 reads & local drafts
    assert.equal(classifyActionPolicy({ toolName: "feishu.search_messages" }).tier, 0);
    assert.equal(classifyActionPolicy({ toolName: "feishu.draft_message" }).tier, 0);
    assert.equal(classifyActionPolicy({ toolName: "slack.get_thread" }).tier, 0);
    assert.equal(classifyActionPolicy({ toolName: "telegram.search_messages" }).tier, 0);
    assert.equal(classifyActionPolicy({ toolName: "apple_imessage.search_messages" }).tier, 0);
    assert.equal(classifyActionPolicy({ toolName: "apple_mail.create_draft" }).tier, 0);
    assert.equal(classifyActionPolicy({ toolName: "apple_shortcuts.list_shortcuts" }).tier, 0);

    // Tier 1 local non-outbound creations
    assert.equal(classifyActionPolicy({ toolName: "apple_notes.create_note" }).tier, 1);
    assert.equal(classifyActionPolicy({ toolName: "apple_reminders.create_reminder" }).tier, 1);

    // Tier 2 all real outbound sends & shortcuts run
    for (const outboundTool of [
      "feishu.send_message",
      "feishu.reply_message",
      "slack.send_message",
      "slack.reply_message",
      "telegram.send_message",
      "apple_imessage.send_message",
      "apple_mail.send_mail",
      "apple_shortcuts.run_shortcut",
    ]) {
      const verdict = classifyActionPolicy({
        toolName: outboundTool,
        args: { name: "Send Notice" },
      });
      assert.equal(verdict.tier, 2, `${outboundTool} must be Tier 2`);
      assert.equal(verdict.requiresApproval, true);
    }
  } finally {
    unregisterIm();
    unregisterNative();
  }

  // Unified executors + MCP Server registration smoke test (offline, 0 real sends)
  const gate = new OutboundConfirmationGate();
  const imExec = createImConnectorsExecutor({
    confirmationGate: gate,
    feishu: { appId: "cli_x", appSecret: "sec_x" },
    slack: { botToken: "xoxb-x" },
    telegram: { botToken: "123:x", authorizedChatIds: ["42"] },
  });
  const mcpCfgRedacted = (await imExec.execute("feishu.mcp_config")) as Record<
    string,
    unknown
  >;
  assert.equal(mcpCfgRedacted.packageName, "@larksuiteoapi/lark-mcp");
  assert.ok(Array.isArray(mcpCfgRedacted.args));
  assert.ok(!(mcpCfgRedacted.args as string[]).includes("sec_x"));

  const nativeExec = createNativeAppsExecutor({
    platform: "linux",
    confirmationGate: gate,
  });
  const linuxRes = (await nativeExec.execute("apple_calendar.list_events")) as Record<
    string,
    unknown
  >;
  assert.equal(linuxRes.status, "platform_not_supported");

  // Register both suites onto a real @modelcontextprotocol/sdk McpServer instance
  const server = new McpServer({ name: "unapp-p1a-test", version: "1.0.0" });
  registerImConnectorMcpTools(server, { confirmationGate: gate });
  registerNativeAppMcpTools(server, { platform: "linux", confirmationGate: gate });
  assert.ok(imExec.listToolNames().length >= 15);
  assert.ok(nativeExec.listToolNames().length >= 14);
});

// ==================== 9. Safe Side-Effect-Free Local Host Probe (Read-Only Only) ====================

test("P1-A Local host read-only probe: safe platform & shortcuts list check with zero side effects", async () => {
  const bridge = new AppleNativeBridge();
  const caps = bridge.probeCapabilities({ includeIMessageProbe: false });
  if (process.platform === "darwin") {
    assert.equal(caps.supported, true);
    assert.equal(caps.status, "supported");
    // Strictly read-only `shortcuts list` check (never runs any shortcut!)
    const listRes = await bridge.shortcuts.listShortcuts();
    assert.ok(
      listRes.ok === true || listRes.status === "command_failed",
      "Read-only shortcuts list must return a structured result without crashing",
    );
  } else {
    assert.equal(caps.supported, false);
    assert.equal(caps.status, "platform_not_supported");
  }
});
