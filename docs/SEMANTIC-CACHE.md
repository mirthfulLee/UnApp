# Local Semantic Cache

[Back to README](../README.md) · [Docs Index](README.md) · [简体中文](SEMANTIC-CACHE.zh-CN.md)

English is the default. Both English and Chinese requests work in either interface language. To try this without connecting an account, choose Local demo and use **New task** for each step.

1. Submit **Create a reading tracker**. Add a fictional record.
2. Submit **Help me track my reading progress**. The interface starts empty. Return to the first task through History to find its record. **帮我追踪课程进度** uses the progress structure with course fields.
3. Submit **Create a home budget**, then **Monitor my travel expenses capped at 2345 in table view**. The new travel budget uses the requested CNY limit and layout. **帮我建一个旅游花费看板，预算是3300元，带图表** is another example.
4. **Settings → Clear interface cache** clears both structural indexes for this PA. Records, pins, preferences and drafts stay in the workspace. After clearing, create a standard tracker or budget to enable semantic lookup for that family again.

## Matching and privacy

The [router](../src/templates.ts) handles named tasks, standard templates and exact reuse first. On a miss in an eligible mode, [semanticLookup](../src/semanticCache.ts) checks the current PA's structural index. A successful built-in template save seeds a family. An empty or stale index, a missing decoder, a blocked storage API or a cancelled lookup produces no semantic result. Existing installations need no data migration. A new successful template save may be needed before the first semantic hit.

The [offline trainer](../tests/semanticCacheTrain.ts) learns 16-dimensional word and Chinese character-pair embeddings with a shared softmax objective on synthetic bilingual phrases. Six Studio subjects share two structures. A seventh class represents nearby unsupported tasks. The bundled [int8 weights](../src/semanticCache/model.ts) are decoded in memory at first eligible lookup. No remote model, model download, account, user training data or network request is involved in lookup. A miss returns to the normal app path. In Codex mode the normal path can still send the request to Codex. Use Local demo for offline checks.

Cosine similarity only proposes a subject. The best score must be at least 0.70 and lead by 0.20. The [independent validator](../src/semanticCache/validate.ts) must match the whole request and confirm the same subject. Only explicit slots are returned. An amount must describe a positive integer CNY budget or cap up to 999,999,999. A payment, another currency, an open or edit command, negation, mixed subjects, extra actions or a conflicting option causes a miss. Inputs over 192 UTF-16 units are skipped. Unsupported paraphrases can miss even at high similarity.

The index stores up to 24 revision, scope digest and family entries per PA in browser local storage. It contains no text, query vectors, slots, record IDs or grants. The model is shared static code. The cache scope covers the current PA and directory, grants, mode, language, day, manifest, catalog and effective preferences. The router checks the original recipe and its digest before binding. A semantic hit never supplies an existing task or replay key. It always creates a fresh surface. Global appearance supplies defaults, learned scene and component properties refine them, and explicit view properties stay fixed. For example a table request can still inherit learned spacing for records. Changing effective preferences requires a matching scope again.

## Offline evidence and reproduction

See [Fixtures](../tests/semanticCacheCases.ts).

In isolated Chromium, 37 of 37 supported synthetic paraphrases matched their expected specs and 0 of 66 counterexamples triggered semantic reuse. Changing PA or UI language invalidated the match. Restoring the original PA and language recovered it. The isolated page made zero unexpected requests. This measures the fixed bilingual fixture set after seeding both families. It does not estimate the hit rate on arbitrary traffic.

The first seeded lookup including model decoding took 1.10 ms in one run. For warm lookups, the median was 0.006 ms and p95 was 0.011 ms. The corresponding route times including scope calculation, exact checks, recipe verification and binding were 0.16 and 0.29 ms. These are percentiles of 50 batch means, with 100 calls per lookup batch and 10 calls per route batch to limit timer rounding. They exclude page startup, queue processing, rendering and any fallback service.

Run from the project root. The browser benchmark bundles modules in memory, intercepts navigation and blocks other requests. It does not start or deploy a service.

```sh
node --test tests/semanticCache.test.ts
UNAPP_LANGUAGE=zh node --test tests/semanticCache.test.ts
node tests/semanticCacheBench.mjs
```

For intentional model regeneration, run `node tests/semanticCacheTrain.ts`. This overwrites only the generated weights module. Rerun both suites after changing the vocabulary, tokenizer, thresholds or validation rules.
