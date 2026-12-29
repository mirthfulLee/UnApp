---
id: xiaohongshu-creator
title: Xiaohongshu Web & Creator Center (Browser Bridge & Draft-First)
match:
  appNames:
    - Xiaohongshu
    - 小红书
    - RED
  bundleIds: []
  processNames: []
  domains:
    - xiaohongshu.com
    - www.xiaohongshu.com
    - creator.xiaohongshu.com
preferredStrategy: browser-bridge
shortcuts:
  focusSearch: /
  saveDraft: Click 存草稿 (Save Draft)
  openCreatorPublish: Navigate to creator.xiaohongshu.com/publish/publish
verificationInvariants:
  - Prefer stateful browser-bridge over desktop screenshot clicks whenever an authenticated browser tab is available.
  - Before saving a draft or requesting publish confirmation, read back the note title, body copy, uploaded media count, visibility setting, and topic tags to verify accuracy.
  - Default to saving as draft (存草稿) first; never click 发布笔记 or Publish without explicit ActionConfirmCard approval.
confirmRequiredActions:
  - publish_note
  - schedule_note_publication
  - delete_note
  - post_public_comment
  - send_direct_message
blockedActions:
  - bypass_slider_or_captcha
  - enter_account_password_or_sms_code
  - submit_promotion_or_ad_payment
---

# Xiaohongshu Web & Creator Center Guide

Use the authenticated browser bridge as the primary channel for Xiaohongshu browsing, research, and creator publishing. Only fall back to hybrid AX + OCR desktop inspection when operating inside a standalone browser window without bridge attachment.

## 1. Preferred Strategy

- **Primary**: `browser-bridge` (reuses the user's logged-in session with deterministic DOM queries and read-back).
- **Fallback**: `hybrid-ax-ocr` when only desktop window access is available.

## 2. Draft-First Creator Workflow

1. Navigate to the Creator Center publish page (`creator.xiaohongshu.com/publish/publish`) and confirm the creator account is signed in.
2. Upload or verify media assets, then prefill the note title, structured body text, and relevant topic hashtags.
3. Read back the populated fields (title, body, tags, cover preview, visibility scope) to confirm no truncation or formatting corruption occurred.
4. Click **存草稿 (Save Draft)** first so the user's work is safely preserved without public side effects.
5. If the user explicitly requested immediate publication, pause and emit an `ActionConfirmCard` with the note title, summary, visibility, and latest preview screenshot before clicking **发布 (Publish)**.

## 3. Anti-CAPTCHA & Auth Takeover

- If a login modal, SMS verification code prompt, or slider/puzzle CAPTCHA appears, immediately pause into human `takeover` and let the user complete authentication directly.
