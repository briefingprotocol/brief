// What crypto.ts imports as `#crypto` under Node (package.json, imports): Node's own crypto. A
// browser build gets browser-crypto.ts in its place, which implements the same functions.
export { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
