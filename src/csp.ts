import { config } from "zod/v4/core";

// Use the CSP-safe parser before runtime schemas are constructed.
config({ jitless: true });
