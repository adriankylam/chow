// A small zip reader for imports (Mealie backups, Paprika, Tandoor, Nextcloud Cookbook).
// Reads the central directory and inflates entries with the browser's DecompressionStream,
// so nothing big runs on the server (the Worker has 10 ms of CPU per request).

const td = new TextDecoder();

export async function openZip(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // End of central directory: last 22..65557 bytes.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('That file is not a zip');
  let count = dv.getUint16(eocd + 10, true);
  let cdOffset = dv.getUint32(eocd + 16, true);
  // Zip64 (backups over 4 GB or 65k files).
  if (cdOffset === 0xffffffff || count === 0xffff) {
    const loc = eocd - 20;
    if (loc >= 0 && dv.getUint32(loc, true) === 0x07064b50) {
      const z = Number(dv.getBigUint64(loc + 8, true));
      count = Number(dv.getBigUint64(z + 32, true));
      cdOffset = Number(dv.getBigUint64(z + 48, true));
    }
  }
  const entries = new Map();
  let p = cdOffset;
  for (let n = 0; n < count && dv.getUint32(p, true) === 0x02014b50; n++) {
    const method = dv.getUint16(p + 10, true);
    let csize = dv.getUint32(p + 20, true);
    let usize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    let local = dv.getUint32(p + 42, true);
    const name = td.decode(buf.subarray(p + 46, p + 46 + nameLen));
    // Zip64 extra field.
    let e = p + 46 + nameLen;
    const end = e + extraLen;
    while (e + 4 <= end) {
      const id = dv.getUint16(e, true);
      const len = dv.getUint16(e + 2, true);
      if (id === 1) {
        let q = e + 4;
        if (usize === 0xffffffff) { usize = Number(dv.getBigUint64(q, true)); q += 8; }
        if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(q, true)); q += 8; }
        if (local === 0xffffffff) { local = Number(dv.getBigUint64(q, true)); }
      }
      e += 4 + len;
    }
    if (!name.endsWith('/')) entries.set(name, { name, method, csize, usize, local });
    p = end + commentLen;
  }
  const raw = (ent) => {
    const nl = dv.getUint16(ent.local + 26, true);
    const xl = dv.getUint16(ent.local + 28, true);
    const start = ent.local + 30 + nl + xl;
    return buf.subarray(start, start + ent.csize);
  };
  const bytes = async (name) => {
    const ent = typeof name === 'string' ? entries.get(name) : name;
    if (!ent) return null;
    const data = raw(ent);
    if (ent.method === 0) return data;
    if (ent.method === 8) return inflate(data, 'deflate-raw');
    throw new Error(`Can't unpack ${ent.name} (method ${ent.method})`);
  };
  return {
    names: [...entries.keys()],
    has: (n) => entries.has(n),
    find: (re) => [...entries.keys()].filter((n) => re.test(n)),
    bytes,
    text: async (n) => { const b = await bytes(n); return b ? td.decode(b) : null; },
    json: async (n) => { const b = await bytes(n); return b ? JSON.parse(td.decode(b)) : null; },
    blob: async (n, type = '') => { const b = await bytes(n); return b ? new Blob([b], { type }) : null; },
  };
}

export async function inflate(data, format = 'deflate-raw') {
  const s = new Blob([data]).stream().pipeThrough(new DecompressionStream(format));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

export const gunzip = (data) => inflate(data, 'gzip');
export const isZip = (b) => b.length > 3 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
export const isGzip = (b) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;
