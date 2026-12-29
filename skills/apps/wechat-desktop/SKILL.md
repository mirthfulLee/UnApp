---
id: wechat-desktop
title: WeChat Desktop (Hybrid AX + Local OCR Safe Messaging)
match:
  appNames:
    - WeChat
    - 微信
  bundleIds:
    - com.tencent.xinWeChat
  processNames:
    - WeChat
    - WeChat.exe
    - Weixin
    - Weixin.exe
  domains: []
preferredStrategy: hybrid-ax-ocr
shortcuts:
  focusSearch: Cmd+F (macOS) / Ctrl+F (Windows)
  confirmSearchSelection: Enter
  sendMessage: Enter
  insertNewline: Shift+Enter
  closeOverlay: Escape
verificationInvariants:
  - Before typing or sending any message, inspect the window with hybrid OCR and verify that the active conversation header in the top-right pane matches the intended contact or group name.
  - Before requesting send confirmation, verify via read-back or OCR on the bottom composer region that the drafted message text matches user intent and contains no leftover text from another chat.
  - Never send Enter or click Send directly without an approved ActionConfirmCard that includes the latest window preview screenshot.
confirmRequiredActions:
  - send_message
  - click_send_button
  - press_enter_to_send
  - delete_conversation_or_message
  - send_file_or_red_packet
blockedActions:
  - enter_payment_password
  - submit_wechat_pay
  - scan_or_approve_login_qr_without_human
  - bypass_account_security_verification
---

# WeChat Desktop Navigation & Safety Guide

WeChat Desktop (including macOS 4.x and Qt-based Windows builds) renders most conversation lists and chat bubbles on a custom canvas with sparse native Accessibility nodes. Always combine background window capture with local Vision/WinRT OCR (`ocrMode: "auto"` or `"always"`).

## 1. Reading Unread Summaries & Chat History (Read-Only, Tier 0)

1. Call `computer_inspect_window` with `app: "WeChat"` and `ocrMode: "auto"` (auto-triggers local OCR when native AX elements are sparse).
2. Read the left sidebar OCR blocks for conversation names, timestamps, and unread previews.
3. To inspect a specific chat without altering drafts:
   - Click the contact's OCR text block in the left sidebar, or use `Cmd+F` / `Ctrl+F` to search.
   - Re-run `computer_inspect_window` to read the right-hand message bubbles via OCR.
4. Summarize unread items cleanly without modifying any message composer.

## 2. Outbound Messaging Safe Workflow (Draft First, Confirm Before Send)

1. **Search Target Contact**:
   - Focus search via `hotkey` (`Cmd+F` on macOS, `Ctrl+F` on Windows) or click the OCR `"搜索"` / `"Search"` box.
   - Enter the exact target contact or group name and select the matching result.
2. **Mandatory Recipient Header Verification (Invariant)**:
   - Run `computer_inspect_window(app: "WeChat", ocrMode: "always")`.
   - Confirm that the OCR text in the top header of the right-hand chat pane matches the intended recipient or group name.
   - If the header does not match or is ambiguous (multiple similar contacts), STOP immediately and ask the user to clarify or take over.
3. **Draft & Read-Back Check**:
   - Click into the bottom message composer area and fill the draft message (never include a trailing newline that could auto-send).
   - Re-inspect via `computer_inspect_window` to verify the drafted text is intact inside the composer.
4. **Human Confirmation Gate (`ActionConfirmCard`, Tier 2)**:
   - Present an `ActionConfirmCard` showing the target recipient, exact message content, and the latest window preview screenshot.
   - Only press `Enter` or click `"发送"` / `"Send"` AFTER explicit user approval.

## 3. Automatic Human Takeover Conditions

- Immediately pause into `takeover` if OCR or AX detects a QR login screen, phone confirmation prompt, screen lock, password prompt, or security verification challenge.
