## Summary

<!-- Briefly describe what this PR changes and why. -->

## Type of Change

- [ ] Bug fix (non-breaking change fixing an issue)
- [ ] Feature (new archetype, provider, connector, or extension capability)
- [ ] Documentation / repository governance
- [ ] Refactor / performance / tests

## Verification

<!-- List the exact offline checks you ran and their results. -->

- [ ] `npm run build` passes with 0 TypeScript errors, 0 circular chunk warnings, and 0 chunks `>500 kB`
- [ ] `npm test` passes 100% offline
- [ ] Relevant offline Playwright browser specs pass (if UI / navigation / streaming / MCP flows changed)

## Security & Architecture Checklist

- [ ] Pure Core still boots cleanly with `?extensions=none`
- [ ] No business rows, arbitrary JS/HTML/URLs, or permission grants leak into `ViewSpec` / `Archetype` / `DataBinding` / `NavigationConfig` / `StreamOp`
- [ ] No tokens, API keys, OAuth secrets, or write confirmation tokens are persisted to `localStorage`, `sessionStorage`, or SQLite
- [ ] Write tools enforce two-phase host confirmation (`write_preview` → `confirm`)
- [ ] Bilingual documentation (`*.md` and `*.zh-CN.md`) updated with zero broken links or personal paths
