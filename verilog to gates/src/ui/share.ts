/** Compress the circuit into the URL hash so a link reproduces it exactly. */

export interface SharedState {
  source: string;
  top?: string;
  adderStyle?: string;
}

function toBase64Url(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

async function pipe(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const blob = new Blob([data as BlobPart]);
  const out = blob.stream().pipeThrough(stream as unknown as TransformStream<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

export async function encodeState(st: SharedState): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(st));
  if (typeof CompressionStream === 'undefined') return 'j=' + toBase64Url(json);
  return 's=' + toBase64Url(await pipe(json, new CompressionStream('deflate-raw')));
}

export async function decodeState(hash: string): Promise<SharedState | null> {
  const h = hash.replace(/^#/, '');
  try {
    if (h.startsWith('s=')) {
      const bytes = await pipe(fromBase64Url(h.slice(2)), new DecompressionStream('deflate-raw'));
      return JSON.parse(new TextDecoder().decode(bytes));
    }
    if (h.startsWith('j=')) return JSON.parse(new TextDecoder().decode(fromBase64Url(h.slice(2))));
  } catch {
    return null;
  }
  return null;
}
