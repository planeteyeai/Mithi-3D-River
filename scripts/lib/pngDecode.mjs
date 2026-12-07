import zlib from "node:zlib";

/** Minimal PNG decoder: 8-bit, non-interlaced, colour types 0/2/3/4/6. Returns RGBA. */
export function decodePng(buf) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!sig.every((b, i) => buf[i] === b)) throw new Error("not a PNG");
  let pos = 8;
  let ihdr = null;
  let plte = null;
  let trns = null;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") ihdr = { w: body.readUInt32BE(0), h: body.readUInt32BE(4), depth: body[8], ct: body[9], interlace: body[12] };
    else if (type === "PLTE") plte = body;
    else if (type === "tRNS") trns = body;
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  if (!ihdr) throw new Error("PNG missing IHDR");
  if (ihdr.depth !== 8 || ihdr.interlace !== 0) throw new Error("unsupported PNG (need 8-bit, non-interlaced)");
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ihdr.ct];
  if (!channels) throw new Error(`unsupported PNG colour type ${ihdr.ct}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = ihdr.w * channels;
  const px = Buffer.alloc(ihdr.h * stride);
  for (let y = 0; y < ihdr.h; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[dst + x - channels] : 0;
      const b = y > 0 ? px[dst - stride + x] : 0;
      const c = x >= channels && y > 0 ? px[dst - stride + x - channels] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[dst + x] = v & 255;
    }
  }
  const data = new Uint8ClampedArray(ihdr.w * ihdr.h * 4);
  for (let i = 0; i < ihdr.w * ihdr.h; i++) {
    const s = i * channels;
    const o = i * 4;
    if (ihdr.ct === 6) data.set([px[s], px[s + 1], px[s + 2], px[s + 3]], o);
    else if (ihdr.ct === 2) data.set([px[s], px[s + 1], px[s + 2], 255], o);
    else if (ihdr.ct === 0) data.set([px[s], px[s], px[s], 255], o);
    else if (ihdr.ct === 4) data.set([px[s], px[s], px[s], px[s + 1]], o);
    else {
      const k = px[s] * 3;
      data.set([plte[k], plte[k + 1], plte[k + 2], trns && px[s] < trns.length ? trns[px[s]] : 255], o);
    }
  }
  return { width: ihdr.w, height: ihdr.h, data };
}

const BOX_KEYS = ["north", "south", "east", "west"];

/** Pull the GroundOverlay PNG + LatLonBox out of a JalNetra KML string. */
export function readGroundOverlay(kmlText) {
  const href = /<(?:\w+:)?href>\s*data:image\/png;base64,([A-Za-z0-9+/=\s]+?)\s*<\/(?:\w+:)?href>/i.exec(kmlText);
  if (!href) throw new Error("KML has no embedded PNG GroundOverlay");
  const box = {};
  for (const k of BOX_KEYS) {
    const re = new RegExp("<(?:\\w+:)?" + k + ">\\s*([-\\d.eE+]+)\\s*</(?:\\w+:)?" + k + ">", "i");
    const m = re.exec(kmlText);
    if (!m) throw new Error(`KML LatLonBox missing <${k}>`);
    box[k] = Number(m[1]);
  }
  return { ...decodePng(Buffer.from(href[1].replace(/\s+/g, ""), "base64")), bounds: box };
}
