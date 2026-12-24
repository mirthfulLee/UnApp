import { product } from "../src/google.ts";
import { probe } from "./googleTools.ts";
const [name] = process.argv.slice(2);
if (name && !product.safeParse(name).success) {
  console.error("使用方式: npm run check:google -- [gmail|calendar|sheets|drive]");
  process.exitCode = 2;
} else {
  for (const id of name ? [product.parse(name)] : product.options) {
    const checks = await probe(id);
    console.log(id, checks);
    if (!Object.values(checks).every(Boolean)) process.exitCode = 1;
  }
}
