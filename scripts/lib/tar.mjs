// Минимальное чтение tar (ustar + pax/GNU длинные имена) — для архивов GitHub без внешнего tar.

import zlib from 'node:zlib';

const text = (buf, start, length) => {
  const slice = buf.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
};

const octal = (buf, start, length) => parseInt(text(buf, start, length).trim() || '0', 8);

// Контрольная сумма заголовка: сумма байтов, где поле checksum (148..155) считается пробелами.
function checksumOk(header) {
  const stored = octal(header, 148, 8);
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += i >= 148 && i < 156 ? 0x20 : header[i];
  return sum === stored;
}

function paxRecords(data) {
  const out = {};
  let i = 0;
  while (i < data.length) {
    const space = data.indexOf(0x20, i);
    if (space === -1) break;
    const length = Number(data.subarray(i, space).toString('ascii'));
    if (!length) break;
    const record = data.subarray(space + 1, i + length - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    i += length;
  }
  return out;
}

// [{ path, type: 'file' | 'dir' | 'link', data?, mode }] из .tar.gz.
export function readTarGz(buffer) {
  const tar = zlib.gunzipSync(buffer);
  const entries = [];
  let longName = null;
  let pax = {};
  let global = {};
  let ended = false;
  for (let offset = 0; offset < tar.length; ) {
    if (offset + 512 > tar.length) throw new Error('tar: архив обрезан (неполный заголовок)');
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) {
      ended = true;
      break;
    }
    if (!checksumOk(header)) throw new Error(`tar: повреждённый заголовок на смещении ${offset} — это не tar или архив испорчен`);
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 0x30);
    if (offset + 512 + size > tar.length) throw new Error('tar: архив обрезан (данные файла неполные)');
    const data = tar.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      pax = paxRecords(data);
      continue;
    }
    if (type === 'g') {
      global = { ...global, ...paxRecords(data) };
      continue;
    }
    if (type === 'L') {
      longName = text(data, 0, data.length);
      continue;
    }
    const prefix = text(header, 345, 155);
    const name = pax.path ?? longName ?? (prefix ? `${prefix}/${text(header, 0, 100)}` : text(header, 0, 100));
    longName = null;
    pax = {};
    const mode = octal(header, 100, 8);
    if (type === '0' || type === '\0' || type === '7') entries.push({ path: name, type: 'file', data, mode });
    else if (type === '5') entries.push({ path: name, type: 'dir', mode });
    else if (type === '2') entries.push({ path: name, type: 'link', mode });
  }
  if (!ended && !entries.length) throw new Error('tar: пустой или не tar-архив');
  return { entries, comment: global.comment ?? null };
}
