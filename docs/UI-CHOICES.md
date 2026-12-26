# Studio Display Preferences (`uiChoices`)

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](UI-CHOICES.zh-CN.md)

UnApp lets you set default layout (`table` / `cards`) and spacing density (`compact` / `comfortable`) per viewport tier (Desktop / Tablet / Mobile — see [Responsive Rendering](RESPONSIVE.md)) and optionally learn component-level preferences across similar apps.

## Try it locally

1. In **Settings → General → Interface defaults**, choose **Cards** and **Compact**. A fresh profile uses English and **Auto**. Auto uses the design's layout and comfortable spacing when there are no more specific choices.
2. Create a reading tracker. Choose **Table** under **Layout**. Under **Spacing for**, choose **Metrics** and set **Density** to **Comfortable**. Records stay compact. Change the scope to **Records** or **Chart** to adjust those independently.
3. Create a course tracker and repeat both choices. Create a project tracker. It opens with a table, comfortable metrics and compact records. **Create another project tracker in cards** changes only the requested layout. **Build a travel budget** keeps the PA defaults until a more specific budget preference applies.
4. Change the default density. Settings retain the learned combinations listed below the learning switch. The new default fills gaps in future apps. Existing and pinned apps retain their saved presentation, records, filters, sort order, drafts and original language.
5. **Reset this view** applies the latest PA defaults to the open app and withdraws its votes. With Auto it restores the design and comfortable spacing. **Restore defaults** in Settings removes only the broad defaults. Turn off **Learn from similar apps** to pause collection and reuse. **Clear learned combinations** removes all combination votes for this PA, retaining the defaults and pause setting.

## Scope and precedence

- New Studio apps resolve each property separately. A requested layout or a layout selected while the app is loading wins for that app. A layout change leaves learned spacing available. Existing confirmed scene preferences and eligible same-scene learning are used before broader matches. Matching component and scene choices refine PA defaults. The original Studio design fills unset properties.
- Two different apps must explicitly select the same value for a property. Each app contributes its latest selection for that property. When competing values qualify, the pair with the most recent second supporting choice wins. A switch back and forth in one view cannot train another scene by itself. At most 48 selections are retained. There is no training on opening, input contents, model output or default application.
- Similarity uses the demo or personal lane and the presence of progress, limit, chart and month controls in the validated design. A progress tracker and a monthly budget are separate. Two unrelated custom designs with the same structure can share choices. Launching a new Studio instance from Scenes also applies these choices. Opening the original keeps its view.
- Data is local to the browser profile, origin and PA. Users sharing a browser profile and PA also share these settings. The scoped `personal-agent.ui-choices.1` store contains typed settings, a clear timestamp when applicable, structural flags, presentation choices and random vote tokens. It contains no task IDs, titles, fields, prompts, rows or drafts. Existing Personal Intelligence history remains managed separately. Pause and clear suppress replay of the corresponding automatic layout during new app creation without deleting older history or confirmed preferences.
- Cache lookup includes active combinations and defaults. No extra scope is needed on an untouched profile. A changed scope prevents stale reuse. Clearing the interface cache preserves display choices. Reopening existing work never trains a new combination. A delayed draft can change the layout before the record is reviewed and saved.

## Offline checks

Run with Node 24 and Playwright. Set `CHOICES_DIST` to a freshly built `dist` directory for fully intercepted browser checks, or run against the local preview at `http://127.0.0.1:4217`. The tests block external requests and mock the progressive model reply.

```sh
node --test tests/uiChoices.test.ts tests/fastUi.test.ts tests/evolution.test.ts
npm run build
npx playwright test tests/uiChoices.spec.ts --workers=1 --reporter=list
```
