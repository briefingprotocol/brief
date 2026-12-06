declare module "*rust/dist/briefingprotocol.mjs" {
  export default function init(input?: { module_or_path: Uint8Array | URL }): Promise<unknown>;
  export function initSync(input: { module: Uint8Array }): unknown;
  export function check_public_key(bytes: Uint8Array): boolean;
  export function xwing_public_key(seed: Uint8Array): Uint8Array;
  export function seal(key: Uint8Array, info: Uint8Array, plaintext: Uint8Array): Uint8Array;
  export function open(seed: Uint8Array, info: Uint8Array, sealed: Uint8Array): Uint8Array;
}
