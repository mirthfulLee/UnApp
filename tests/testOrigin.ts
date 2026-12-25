export const TEST_PORT = process.env.UNAPP_TEST_PORT?.trim() || "4299";
export const TEST_ORIGIN = `http://127.0.0.1:${TEST_PORT}`;

let scopeSeq = 0;
export function freshScope(prefix: string): string {
  scopeSeq += 1;
  return `${prefix}-${Date.now()}-${scopeSeq}`;
}
