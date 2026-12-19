// The Studio messages used here contain varints and length-delimited fields.
// Fixed-width fields in newer replies can be skipped without decoding them.
export function uint(field, value) {
  return [...varint(field * 8), ...varint(value)];
}

export function message(field, body = []) {
  return [...varint(field * 8 + 2), ...varint(body.length), ...body];
}

export function string(field, value) {
  return message(field, new TextEncoder().encode(value));
}

function varint(value) {
  let remaining = BigInt(value);
  const bytes = [];
  while (remaining > 127n) {
    bytes.push(Number(remaining & 127n) | 128);
    remaining >>= 7n;
  }
  bytes.push(Number(remaining));
  return bytes;
}

function varintReader(bytes) {
  let offset = 0;
  return {
    get offset() { return offset; },
    skip(length) { offset += length; },
    read() {
      let value = 0n;
      for (let bit = 0n; bit <= 63n && offset < bytes.length; bit += 7n) {
        const byte = bytes[offset++];
        value |= BigInt(byte & 127) << bit;
        if (byte < 128) return Number(value);
      }
      throw new Error("Studio 応答の形式が不正です。");
    },
  };
}

export function decode(bytes = []) {
  const fields = new Map();
  const reader = varintReader(bytes);
  while (reader.offset < bytes.length) {
    const tag = reader.read();
    const field = Math.floor(tag / 8);
    const type = tag % 8;
    if (!field) throw new Error("Studio 応答の形式が不正です。");

    let value;
    if (type === 0) {
      value = reader.read();
    } else {
      const length = type === 2 ? reader.read() : type === 1 ? 8 : type === 5 ? 4 : -1;
      if (length < 0 || length > bytes.length - reader.offset) {
        throw new Error("Studio 応答の長さが不正です。");
      }
      if (type === 2) value = bytes.slice(reader.offset, reader.offset + length);
      reader.skip(length);
    }
    if (value === undefined) continue;
    const values = fields.get(field) ?? [];
    values.push(value);
    fields.set(field, values);
  }

  return fields;
}

export function repeatedUint(fields, field) {
  const values = [];
  for (const entry of fields.get(field) ?? []) {
    if (typeof entry === "number") {
      values.push(entry);
    } else {
      const reader = varintReader(entry);
      while (reader.offset < entry.length) values.push(reader.read());
    }
  }
  return values;
}

export const first = (fields, field, fallback) => fields.get(field)?.[0] ?? fallback;
export const nested = (fields, field) => decode(first(fields, field));
export const text = (fields, field) => new TextDecoder().decode(first(fields, field));
export const zigzag = (value) => (value >>> 1) ^ -(value & 1);
export const sint = (field, value) => uint(field, ((value << 1) ^ (value >> 31)) >>> 0);
