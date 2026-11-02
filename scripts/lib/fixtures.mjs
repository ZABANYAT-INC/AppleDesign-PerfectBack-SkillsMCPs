// Фикстуры для тестов: PNG и GLB (сфера с текстурой) без зависимостей.

import fs from 'node:fs';
import zlib from 'node:zlib';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0);
  return Buffer.concat([head, data, crc]);
}

// RGB PNG с плавным узором и лёгким шумом: сжимается, но не до нуля.
export function makePng(width, height) {
  const row = width * 3 + 1;
  const raw = Buffer.alloc(row * height);
  let seed = 7;
  for (let y = 0; y < height; y += 1) {
    raw[y * row] = 0;
    for (let x = 0; x < width; x += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const noise = (seed >> 16) & 15;
      const i = y * row + 1 + x * 3;
      raw[i] = (x * 255) / width + noise;
      raw[i + 1] = (y * 255) / height + noise;
      raw[i + 2] = 128 + 100 * Math.sin((x + y) / 40) + noise;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

const pad4 = (buf, fill = 0) => (buf.length % 4 ? Buffer.concat([buf, Buffer.alloc(4 - (buf.length % 4), fill)]) : buf);

// UV-сфера: segments × rings, ~2·segments·rings треугольников; опционально — текстура PNG size×size.
export function makeGlb(file, { segments = 64, rings = 48, texture = 0 } = {}) {
  const positions = [];
  const normals = [];
  const uvs = [];
  for (let r = 0; r <= rings; r += 1) {
    const v = r / rings;
    const theta = v * Math.PI;
    for (let s = 0; s <= segments; s += 1) {
      const u = s / segments;
      const phi = u * Math.PI * 2;
      const x = Math.sin(theta) * Math.cos(phi);
      const y = Math.cos(theta);
      const z = Math.sin(theta) * Math.sin(phi);
      positions.push(x, y, z);
      normals.push(x, y, z);
      uvs.push(u, v);
    }
  }
  const indices = [];
  for (let r = 0; r < rings; r += 1) {
    for (let s = 0; s < segments; s += 1) {
      const a = r * (segments + 1) + s;
      const b = a + segments + 1;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const parts = [Buffer.from(new Float32Array(positions).buffer), Buffer.from(new Float32Array(normals).buffer), Buffer.from(new Float32Array(uvs).buffer), Buffer.from(new Uint32Array(indices).buffer)];
  const png = texture ? makePng(texture, texture) : null;
  if (png) parts.push(png);
  const views = [];
  let offset = 0;
  const chunks = [];
  for (const [i, part] of parts.entries()) {
    const padded = pad4(part);
    views.push({ buffer: 0, byteOffset: offset, byteLength: part.length, ...(i < 3 ? { target: 34962 } : i === 3 ? { target: 34963 } : {}) });
    chunks.push(padded);
    offset += padded.length;
  }
  const vertexCount = positions.length / 3;
  const json = {
    asset: { version: '2.0', generator: 'agent-kit fixtures' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Sphere', mesh: 0 }],
    meshes: [{ name: 'Sphere', primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ name: 'Surface', pbrMetallicRoughness: { metallicFactor: 0.1, roughnessFactor: 0.6, ...(png ? { baseColorTexture: { index: 0 } } : {}) } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertexCount, type: 'VEC3', min: [-1, -1, -1], max: [1, 1, 1] },
      { bufferView: 1, componentType: 5126, count: vertexCount, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: vertexCount, type: 'VEC2' },
      { bufferView: 3, componentType: 5125, count: indices.length, type: 'SCALAR' },
    ],
    bufferViews: views,
    buffers: [{ byteLength: offset }],
    ...(png ? { images: [{ bufferView: 4, mimeType: 'image/png' }], textures: [{ source: 0, sampler: 0 }], samplers: [{}] } : {}),
  };
  const jsonBuf = pad4(Buffer.from(JSON.stringify(json), 'utf8'), 0x20);
  const bin = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + bin.length, 8);
  const jsonHead = Buffer.alloc(8);
  jsonHead.writeUInt32LE(jsonBuf.length, 0);
  jsonHead.writeUInt32LE(0x4e4f534a, 4);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(bin.length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  fs.writeFileSync(file, Buffer.concat([header, jsonHead, jsonBuf, binHead, bin]));
  return { triangles: indices.length / 3, vertices: vertexCount };
}
