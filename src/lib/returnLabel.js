const TYPES = {
  "application/pdf": { extension: "pdf", magic: (bytes) => new TextDecoder().decode(bytes.slice(0, 4)) === "%PDF" },
  "image/png": { extension: "png", magic: (bytes) => bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value) },
  "image/jpeg": { extension: "jpg", magic: (bytes) => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff },
};

export function validateReturnLabel({ type, size, bytes }) {
  const spec = TYPES[type];
  if (!spec || !Number.isInteger(size) || size < 1 || size > 4 * 1024 * 1024) return null;
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  return spec.magic(data) ? { extension: spec.extension, type } : null;
}
