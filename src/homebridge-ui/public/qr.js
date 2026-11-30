/**
 * A QR code encoder for the Matter pairing code, so the settings page needs
 * no library. Byte mode, error correction level M, versions 1 to 10, the
 * mask chosen by the standard's penalty rules (ISO/IEC 18004).
 */

/** Error correction codewords per block, and blocks, for level M by version */
const ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const MAX_VERSION = 10;
/** Level M in the format information */
const LEVEL_M = 0;

/** The dark (true) and light modules of the QR code for a text */
export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(text)];
  const version = versionFor(bytes.length);
  const code = new Code(version);

  code.drawFunctionPatterns();
  code.drawCodewords(
    withErrorCorrection(dataCodewords(bytes, version), version),
  );

  let best = 0;
  let lowest = Infinity;

  for (let mask = 0; mask < 8; mask++) {
    code.applyMask(mask);
    code.drawFormatBits(mask);

    const penalty = code.penalty();

    if (penalty < lowest) {
      best = mask;
      lowest = penalty;
    }

    code.applyMask(mask);
  }

  code.applyMask(best);
  code.drawFormatBits(best);

  return code.modules;
}

/** The QR code as an SVG, in the current text colour, with a quiet zone */
export function qrSvg(text, quiet = 4) {
  const modules = qrMatrix(text);
  const size = modules.length + quiet * 2;
  let path = '';

  modules.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) {
        path += `M${x + quiet},${y + quiet}h1v1h-1z`;
      }
    }),
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img"><path fill="currentColor" d="${path}"/></svg>`;
}

// ── Codewords ────────────────────────────────────────────────────────────

const sizeOf = (version) => version * 4 + 17;

/** Modules left for data and error correction once the patterns are drawn */
function rawModules(version) {
  let result = (16 * version + 128) * version + 64;

  if (version >= 2) {
    const aligns = Math.floor(version / 7) + 2;

    result -= (25 * aligns - 10) * aligns - 55;

    if (version >= 7) {
      result -= 36;
    }
  }

  return result;
}

const dataCapacity = (version) =>
  Math.floor(rawModules(version) / 8) -
  ECC_PER_BLOCK[version] * BLOCKS[version];

function versionFor(length) {
  for (let version = 1; version <= MAX_VERSION; version++) {
    const countBits = version < 10 ? 8 : 16;

    if (4 + countBits + length * 8 <= dataCapacity(version) * 8) {
      return version;
    }
  }

  throw new Error('Text too long for a QR code');
}

function dataCodewords(bytes, version) {
  const bits = [];
  const push = (value, length) => {
    for (let i = length - 1; i >= 0; i--) {
      bits.push((value >>> i) & 1);
    }
  };

  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  bytes.forEach((byte) => push(byte, 8));

  const capacity = dataCapacity(version) * 8;

  push(0, Math.min(4, capacity - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);

  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) {
    push(pad, 8);
  }

  const codewords = [];

  for (let i = 0; i < bits.length; i += 8) {
    codewords.push(
      bits.slice(i, i + 8).reduce((byte, bit) => (byte << 1) | bit),
    );
  }

  return codewords;
}

/** Split the data into blocks, add each block's error correction, interleave */
function withErrorCorrection(data, version) {
  const blockCount = BLOCKS[version];
  const eccLength = ECC_PER_BLOCK[version];
  const raw = Math.floor(rawModules(version) / 8);
  const shortBlocks = blockCount - (raw % blockCount);
  const shortLength = Math.floor(raw / blockCount);
  const divisor = rsDivisor(eccLength);
  const blocks = [];

  for (let i = 0, k = 0; i < blockCount; i++) {
    const length = shortLength - eccLength + (i < shortBlocks ? 0 : 1);
    const block = data.slice(k, k + length);

    k += length;

    const ecc = rsRemainder(block, divisor);

    if (i < shortBlocks) {
      block.push(0);
    }

    blocks.push([...block, ...ecc]);
  }

  const result = [];

  for (let i = 0; i < blocks[0].length; i++) {
    blocks.forEach((block, j) => {
      // Short blocks have a placeholder where long blocks have their last data byte
      if (i !== shortLength - eccLength || j >= shortBlocks) {
        result.push(block[i]);
      }
    });
  }

  return result;
}

// ── Reed-Solomon over GF(256) ────────────────────────────────────────────

function gfMultiply(x, y) {
  let z = 0;

  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }

  return z;
}

function rsDivisor(degree) {
  const result = new Array(degree).fill(0);
  let root = 1;

  result[degree - 1] = 1;

  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMultiply(result[j], root);

      if (j + 1 < degree) {
        result[j] ^= result[j + 1];
      }
    }

    root = gfMultiply(root, 0x02);
  }

  return result;
}

function rsRemainder(data, divisor) {
  const result = new Array(divisor.length).fill(0);

  for (const byte of data) {
    const factor = byte ^ result.shift();

    result.push(0);
    divisor.forEach((coefficient, i) => {
      result[i] ^= gfMultiply(coefficient, factor);
    });
  }

  return result;
}

// ── The module grid ──────────────────────────────────────────────────────

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

class Code {
  constructor(version) {
    this.version = version;
    this.size = sizeOf(version);
    this.modules = grid(this.size);
    this.isFunction = grid(this.size);
  }

  set(x, y, dark) {
    this.modules[y][x] = dark;
    this.isFunction[y][x] = true;
  }

  drawFunctionPatterns() {
    const { size } = this;

    for (let i = 0; i < size; i++) {
      this.set(6, i, i % 2 === 0);
      this.set(i, 6, i % 2 === 0);
    }

    this.drawFinder(3, 3);
    this.drawFinder(size - 4, 3);
    this.drawFinder(3, size - 4);

    const aligns = this.alignmentPositions();
    const last = aligns.length - 1;

    aligns.forEach((x, i) =>
      aligns.forEach((y, j) => {
        const nearFinder =
          (i === 0 && j === 0) ||
          (i === 0 && j === last) ||
          (i === last && j === 0);

        if (!nearFinder) {
          this.drawAlignment(x, y);
        }
      }),
    );

    // Reserve the format areas until a mask is chosen
    this.drawFormatBits(0);
    this.drawVersion();
  }

  drawFinder(x, y) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        const xx = x + dx;
        const yy = y + dy;

        if (xx >= 0 && xx < this.size && yy >= 0 && yy < this.size) {
          this.set(xx, yy, distance !== 2 && distance !== 4);
        }
      }
    }
  }

  drawAlignment(x, y) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        this.set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  }

  alignmentPositions() {
    const { version, size } = this;

    if (version === 1) {
      return [];
    }

    const count = Math.floor(version / 7) + 2;
    const step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
    const result = [6];

    for (let position = size - 7; result.length < count; position -= step) {
      result.splice(1, 0, position);
    }

    return result;
  }

  drawFormatBits(mask) {
    const data = (LEVEL_M << 3) | mask;
    let remainder = data;

    for (let i = 0; i < 10; i++) {
      remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
    }

    const bits = ((data << 10) | remainder) ^ 0x5412;
    const bit = (i) => ((bits >>> i) & 1) === 1;
    const { size } = this;

    for (let i = 0; i <= 5; i++) {
      this.set(8, i, bit(i));
    }

    this.set(8, 7, bit(6));
    this.set(8, 8, bit(7));
    this.set(7, 8, bit(8));

    for (let i = 9; i < 15; i++) {
      this.set(14 - i, 8, bit(i));
    }

    for (let i = 0; i < 8; i++) {
      this.set(size - 1 - i, 8, bit(i));
    }

    for (let i = 8; i < 15; i++) {
      this.set(8, size - 15 + i, bit(i));
    }

    this.set(8, size - 8, true);
  }

  drawVersion() {
    if (this.version < 7) {
      return;
    }

    let remainder = this.version;

    for (let i = 0; i < 12; i++) {
      remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
    }

    const bits = (this.version << 12) | remainder;

    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = this.size - 11 + (i % 3);
      const b = Math.floor(i / 3);

      this.set(a, b, dark);
      this.set(b, a, dark);
    }
  }

  /** Lay the codewords in the zigzag the standard prescribes */
  drawCodewords(codewords) {
    const { size } = this;
    let i = 0;

    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) {
        right = 5;
      }

      for (let vertical = 0; vertical < size; vertical++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vertical : vertical;

          if (!this.isFunction[y][x] && i < codewords.length * 8) {
            this.modules[y][x] =
              ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
            i++;
          }
        }
      }
    }
  }

  /** Flip the data modules the mask selects; applying it twice undoes it */
  applyMask(mask) {
    const flip = MASKS[mask];

    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (!this.isFunction[y][x] && flip(x, y)) {
          this.modules[y][x] = !this.modules[y][x];
        }
      }
    }
  }

  /** The standard's penalty for how hard the code is to read */
  penalty() {
    const { modules, size } = this;
    const columns = modules.map((_, x) => modules.map((row) => row[x]));
    let result = 0;

    for (const line of [...modules, ...columns]) {
      result += runPenalty(line) + finderPenalty(line);
    }

    for (let y = 0; y < size - 1; y++) {
      for (let x = 0; x < size - 1; x++) {
        const dark = modules[y][x];

        if (
          dark === modules[y][x + 1] &&
          dark === modules[y + 1][x] &&
          dark === modules[y + 1][x + 1]
        ) {
          result += 3;
        }
      }
    }

    const dark = modules.flat().filter(Boolean).length;
    const total = size * size;

    return (
      result + (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10
    );
  }
}

const grid = (size) =>
  Array.from({ length: size }, () => new Array(size).fill(false));

/** Five or more modules of one colour in a row */
function runPenalty(line) {
  let result = 0;
  let run = 1;

  for (let i = 1; i <= line.length; i++) {
    if (i < line.length && line[i] === line[i - 1]) {
      run++;
    } else {
      if (run >= 5) {
        result += run - 2;
      }

      run = 1;
    }
  }

  return result;
}

const FINDER_LIKE = [
  [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0],
  [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1],
];

/** Stretches that look like a finder pattern */
function finderPenalty(line) {
  let result = 0;

  for (let i = 0; i + 11 <= line.length; i++) {
    for (const pattern of FINDER_LIKE) {
      if (pattern.every((dark, k) => line[i + k] === (dark === 1))) {
        result += 40;
      }
    }
  }

  return result;
}
