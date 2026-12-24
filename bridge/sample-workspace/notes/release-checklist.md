# Open-Source Release Checklist

- [x] Verify MIT license headers and zero telemetry
- [x] Confirm `?extensions=none` boots pure Core cleanly
- [x] Verify `local-files` rejects `..`, symlinks outside root, `.env`, `*.key`, and `.git`
- [x] Verify `github` MCP supports offline mock and `GITHUB_TOKEN` live REST
- [x] Verify `npm run build` has zero >500 kB chunk warnings
