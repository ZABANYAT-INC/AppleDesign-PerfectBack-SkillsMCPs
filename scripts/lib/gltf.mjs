// Статистика glTF/GLB без зависимостей: размер, треугольники, вызовы отрисовки, текстуры и их размеры,
// расширения (какие декодеры нужны загрузчику). Читает .glb и .gltf (внешние .bin и картинки рядом).

import fs from 'node:fs';
import path from 'node:path';

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

export const LOADER_NEEDS = {
  EXT_meshopt_compression: 'MeshoptDecoder',
  KHR_draco_mesh_compression: 'DRACOLoader (decoder files self-hosted)',
  KHR_texture_basisu: 'KTX2Loader (basis transcoder self-hosted)',
  EXT_texture_webp: 'WebP textures',
  EXT_texture_avif: 'AVIF textures',
  KHR_mesh_quantization: 'quantized attributes',
  EXT_mesh_gpu_instancing: 'GPU instancing',
};

function fromDataUri(uri) {
  const comma = uri.indexOf(',');
  const meta = uri.slice(5, comma);
  const data = uri.slice(comma + 1);
  return meta.endsWith(';base64') ? Buffer.from(data, 'base64') : Buffer.from(decodeURIComponent(data));
}

export function readGltf(file) {
  const raw = fs.readFileSync(file);
  const dir = path.dirname(file);
  let json = null;
  let bin = null;
  let bytes = raw.length;
  if (raw.length >= 12 && raw.readUInt32LE(0) === GLB_MAGIC) {
    const total = Math.min(raw.readUInt32LE(8), raw.length);
    for (let offset = 12; offset + 8 <= total; ) {
      const length = raw.readUInt32LE(offset);
      const type = raw.readUInt32LE(offset + 4);
      const data = raw.subarray(offset + 8, offset + 8 + length);
      if (type === CHUNK_JSON) json = JSON.parse(data.toString('utf8').replace(/[\0\s]+$/, ''));
      else if (type === CHUNK_BIN && !bin) bin = data;
      offset += 8 + length;
    }
    if (!json) throw new Error(`${path.basename(file)}: в GLB нет JSON-блока`);
  } else {
    json = JSON.parse(raw.toString('utf8'));
  }
  const external = new Set();
  const buffers = (json.buffers ?? []).map((buffer, index) => {
    if (!buffer.uri) return index === 0 ? bin : null;
    if (buffer.uri.startsWith('data:')) return fromDataUri(buffer.uri);
    const full = path.join(dir, decodeURIComponent(buffer.uri));
    if (!fs.existsSync(full)) return null;
    external.add(full);
    return fs.readFileSync(full);
  });
  for (const image of json.images ?? []) {
    if (image.uri && !image.uri.startsWith('data:')) {
      const full = path.join(dir, decodeURIComponent(image.uri));
      if (fs.existsSync(full)) external.add(full);
    }
  }
  for (const full of external) bytes += fs.statSync(full).size;
  return { json, buffers, bytes, dir };
}

// Размер картинки по заголовку: PNG, JPEG, WebP, KTX2, AVIF.
export function imageSize(buf) {
  if (!buf || buf.length < 24) return null;
  if (buf.readUInt32BE(0) === 0x89504e47) return { format: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    for (let i = 2; i + 9 < buf.length; ) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buf[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const length = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { format: 'jpeg', width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
      i += 2 + length;
    }
    return { format: 'jpeg', width: 0, height: 0 };
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8 ') return { format: 'webp', width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') {
      const b = buf.subarray(21, 25);
      return { format: 'webp', width: 1 + (((b[1] & 0x3f) << 8) | b[0]), height: 1 + (((b[3] & 0xf) << 10) | (b[2] << 2) | ((b[1] & 0xc0) >> 6)) };
    }
    if (chunk === 'VP8X') return { format: 'webp', width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
  }
  if (buf.subarray(0, 12).equals(Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]))) return { format: 'ktx2', width: buf.readUInt32LE(20), height: buf.readUInt32LE(24) };
  if (buf.toString('ascii', 4, 8) === 'ftyp' && /avi[fs]/.test(buf.toString('ascii', 8, 32))) {
    const at = buf.indexOf('ispe');
    if (at > 0 && at + 16 <= buf.length) return { format: 'avif', width: buf.readUInt32BE(at + 8), height: buf.readUInt32BE(at + 12) };
    return { format: 'avif', width: 0, height: 0 };
  }
  return null;
}

function imageBytes(gltf, image) {
  const { json, buffers, dir } = gltf;
  if (image.bufferView !== undefined) {
    const view = json.bufferViews?.[image.bufferView];
    const buffer = view ? buffers[view.buffer ?? 0] : null;
    return buffer ? buffer.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength) : null;
  }
  if (image.uri?.startsWith('data:')) return fromDataUri(image.uri);
  if (image.uri) {
    const full = path.join(dir, decodeURIComponent(image.uri));
    return fs.existsSync(full) ? fs.readFileSync(full) : null;
  }
  return null;
}

function primitiveTriangles(json, primitive) {
  const mode = primitive.mode ?? 4;
  const accessor = primitive.indices !== undefined ? json.accessors?.[primitive.indices] : json.accessors?.[primitive.attributes?.POSITION];
  const count = accessor?.count ?? 0;
  if (mode === 4) return Math.floor(count / 3);
  if (mode === 5 || mode === 6) return Math.max(0, count - 2);
  return 0;
}

export function gltfStats(file) {
  const gltf = readGltf(file);
  const { json } = gltf;
  let triangles = 0;
  let drawCalls = 0;
  const visit = (index, seen) => {
    const node = json.nodes?.[index];
    if (!node || seen.has(index)) return;
    seen.add(index);
    if (node.mesh !== undefined) {
      const mesh = json.meshes?.[node.mesh];
      const instancing = node.extensions?.EXT_mesh_gpu_instancing?.attributes;
      const firstAttr = instancing ? Object.values(instancing)[0] : undefined;
      const instances = firstAttr !== undefined ? (json.accessors?.[firstAttr]?.count ?? 1) : 1;
      for (const primitive of mesh?.primitives ?? []) {
        triangles += primitiveTriangles(json, primitive) * instances;
        drawCalls += 1;
      }
    }
    for (const child of node.children ?? []) visit(child, seen);
  };
  const scene = json.scenes?.[json.scene ?? 0];
  if (scene) {
    const seen = new Set();
    for (const root of scene.nodes ?? []) visit(root, seen);
  } else {
    for (const mesh of json.meshes ?? []) {
      for (const primitive of mesh.primitives ?? []) {
        triangles += primitiveTriangles(json, primitive);
        drawCalls += 1;
      }
    }
  }
  const textures = (json.images ?? []).map((image, index) => {
    const data = imageBytes(gltf, image);
    const size = imageSize(data) ?? { format: (image.mimeType ?? '').replace('image/', '') || '?', width: 0, height: 0 };
    return { index, name: image.name ?? '', ...size, bytes: data?.length ?? 0 };
  });
  // Видеопамять: несжатые на GPU форматы распаковываются в RGBA8 (+⅓ на мипмапы); KTX2 считаем ~1 байт на пиксель.
  const vram = textures.reduce((sum, t) => sum + t.width * t.height * (t.format === 'ktx2' ? 1 : 4) * 1.33, 0);
  const extensions = [...new Set([...(json.extensionsUsed ?? []), ...(json.extensionsRequired ?? [])])].sort();
  return {
    file,
    bytes: gltf.bytes,
    triangles,
    drawCalls,
    meshes: json.meshes?.length ?? 0,
    materials: json.materials?.length ?? 0,
    nodes: json.nodes?.length ?? 0,
    animations: json.animations?.length ?? 0,
    textures,
    maxTexture: textures.reduce((max, t) => Math.max(max, t.width, t.height), 0),
    vram: Math.round(vram),
    extensions,
    loader: extensions.filter((ext) => LOADER_NEEDS[ext]).map((ext) => `${LOADER_NEEDS[ext]} (${ext})`),
  };
}
