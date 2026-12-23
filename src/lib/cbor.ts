// Just enough CBOR for WebAuthn.
//
// An attestation object and a COSE key are CBOR, so a passkey provider has to speak it. This is
// the canonical (CTAP2) subset: unsigned and negative integers, byte strings, text strings, arrays
// and maps, with map keys written in the order given. Nothing here parses untrusted input in the
// extension — the browser hands us JSON and we hand CBOR back — and `decode` exists so the tests
// can read back what `encode` wrote.

export type CborValue = number | string | Uint8Array | CborValue[] | Map<number | string, CborValue>;
type Cbor = CborValue;

const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

/** A major type and a length, in the shortest form that holds it. */
function head(major: number, n: number): Uint8Array {
  if (n < 24) return new Uint8Array([(major << 5) | n]);
  if (n < 0x100) return new Uint8Array([(major << 5) | 24, n]);
  if (n < 0x10000) return new Uint8Array([(major << 5) | 25, n >> 8, n & 0xff]);
  return new Uint8Array([(major << 5) | 26, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
}

export function encode(value: Cbor): Uint8Array {
  if (typeof value === "number") {
    if (!Number.isInteger(value)) throw new Error("CBOR here is integers only");
    return value >= 0 ? head(0, value) : head(1, -value - 1);
  }
  if (typeof value === "string") {
    const bytes = new TextEncoder().encode(value);
    return concat([head(3, bytes.length), bytes]);
  }
  if (value instanceof Uint8Array) return concat([head(2, value.length), value]);
  if (Array.isArray(value)) return concat([head(4, value.length), ...value.map(encode)]);
  if (value instanceof Map) {
    const parts = [head(5, value.size)];
    for (const [k, v] of value) parts.push(encode(k as Cbor), encode(v));
    return concat(parts);
  }
  throw new Error("CBOR here can't carry that");
}

export function decode(bytes: Uint8Array): Cbor {
  const [value, read] = decodeAt(bytes, 0);
  if (read !== bytes.length) throw new Error("Trailing bytes after the CBOR value");
  return value;
}

function decodeAt(b: Uint8Array, i: number): [Cbor, number] {
  const major = b[i] >> 5, minor = b[i] & 0x1f;
  let n = minor, at = i + 1;
  if (minor === 24) { n = b[at]; at += 1; }
  else if (minor === 25) { n = (b[at] << 8) | b[at + 1]; at += 2; }
  else if (minor === 26) { n = ((b[at] << 24) >>> 0) + (b[at + 1] << 16) + (b[at + 2] << 8) + b[at + 3]; at += 4; }
  else if (minor > 26) throw new Error("CBOR here doesn't do that length");

  switch (major) {
    case 0: return [n, at];
    case 1: return [-n - 1, at];
    case 2: return [b.subarray(at, at + n), at + n];
    case 3: return [new TextDecoder().decode(b.subarray(at, at + n)), at + n];
    case 4: {
      const out: Cbor[] = [];
      for (let k = 0; k < n; k++) { const [v, next] = decodeAt(b, at); out.push(v); at = next; }
      return [out, at];
    }
    case 5: {
      const out = new Map<number | string, Cbor>();
      for (let k = 0; k < n; k++) {
        const [key, afterKey] = decodeAt(b, at);
        const [v, afterValue] = decodeAt(b, afterKey);
        out.set(key as number | string, v);
        at = afterValue;
      }
      return [out, at];
    }
    default: throw new Error(`CBOR major type ${major} isn't handled here`);
  }
}
