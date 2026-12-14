/**
 * Self-contained pure-TypeScript ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1-10)
 * rendered as a crisp <svg> for HOSTED_URL doorstep QR payloads inside the lazy Delivery chunk.
 */

interface VersionSpec {
  readonly ver: number;
  readonly size: number;
  readonly align: readonly number[];
  readonly ecPerBlock: number;
  readonly g1Blocks: number;
  readonly g1Data: number;
  readonly g2Blocks: number;
  readonly g2Data: number;
}

// ISO/IEC 18004 Table 9 specs for Versions 1..10 at Error Correction Level M
const VERSION_SPECS: readonly VersionSpec[] = [
  { ver: 1, size: 21, align: [], ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0 },
  { ver: 2, size: 25, align: [6, 18], ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0 },
  { ver: 3, size: 29, align: [6, 22], ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0 },
  { ver: 4, size: 33, align: [6, 26], ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0 },
  { ver: 5, size: 37, align: [6, 30], ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0 },
  { ver: 6, size: 41, align: [6, 34], ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0 },
  { ver: 7, size: 45, align: [6, 22, 38], ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0 },
  { ver: 8, size: 49, align: [6, 24, 42], ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39 },
  { ver: 9, size: 53, align: [6, 26, 46], ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37 },
  { ver: 10, size: 57, align: [6, 28, 50], ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44 },
];

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly: Uint8Array = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j += 1) {
      next[j]! ^= poly[j]!;
      next[j + 1]! ^= gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i]! ^ res[0]!;
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j += 1) {
      res[j]! ^= gfMul(gen[j + 1]!, factor);
    }
  }
  return res;
}

function computeFormatBits(maskPattern: number): number {
  // ECC level M = 00 in 5-bit header: (00 << 3) | maskPattern
  const data = maskPattern & 0x07;
  let rem = data << 10;
  const poly = 0x537;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((rem >>> bit) & 1) {
      rem ^= poly << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(ver: number): number {
  let rem = ver << 12;
  const poly = 0x1f25;
  for (let bit = 17; bit >= 12; bit -= 1) {
    if ((rem >>> bit) & 1) {
      rem ^= poly << (bit - 12);
    }
  }
  return (ver << 12) | rem;
}

function encodeCodewords(bytes: Uint8Array, spec: VersionSpec): number[] {
  const totalData = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
  const countBits = spec.ver <= 9 ? 8 : 16;

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator 0100
  pushBits(0b0100, 4);
  pushBits(bytes.length, countBits);
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i]!, 8);
  }

  const maxBits = totalData * 8;
  const terminatorLen = Math.min(4, maxBits - bits.length);
  pushBits(0, terminatorLen);
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const dataBytes: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) {
      b = (b << 1) | (bits[i + j] ?? 0);
    }
    dataBytes.push(b);
  }

  let padToggle = true;
  while (dataBytes.length < totalData) {
    dataBytes.push(padToggle ? 0xec : 0x11);
    padToggle = !padToggle;
  }

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < spec.g1Blocks; b += 1) {
    const slice = Uint8Array.from(dataBytes.slice(offset, offset + spec.g1Data));
    offset += spec.g1Data;
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
  }
  for (let b = 0; b < spec.g2Blocks; b += 1) {
    const slice = Uint8Array.from(dataBytes.slice(offset, offset + spec.g2Data));
    offset += spec.g2Data;
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
  }

  const interleaved: number[] = [];
  const maxDataLen = Math.max(spec.g1Data, spec.g2Data);
  for (let col = 0; col < maxDataLen; col += 1) {
    for (const blk of dataBlocks) {
      if (col < blk.length) interleaved.push(blk[col]!);
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col += 1) {
    for (const blk of ecBlocks) {
      if (col < blk.length) interleaved.push(blk[col]!);
    }
  }
  return interleaved;
}

function maskCondition(pattern: number, r: number, c: number): boolean {
  switch (pattern) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function buildMatrix(text: string): { size: number; modules: boolean[][] } | null {
  const bytes = new TextEncoder().encode(text);
  const spec = VERSION_SPECS.find((s) => {
    const capBytes = Math.floor(
      ((s.g1Blocks * s.g1Data + s.g2Blocks * s.g2Data) * 8 - 4 - (s.ver <= 9 ? 8 : 16)) / 8,
    );
    return bytes.length <= capBytes;
  });
  if (!spec) return null;

  const size = spec.size;
  // 0 = empty/unreserved, 1 = light fixed, 2 = dark fixed
  const fixed = Array.from({ length: size }, () => new Uint8Array(size));
  const setFixed = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      fixed[r]![c] = dark ? 2 : 1;
    }
  };

  const drawFinder = (r0: number, c0: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        if (!inOuter) {
          setFixed(r, c, false);
        } else {
          const border = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const inner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          setFixed(r, c, border || inner);
        }
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns
  const centers = spec.align;
  for (const r0 of centers) {
    for (const c0 of centers) {
      if (fixed[r0]![c0] !== 0) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setFixed(r0 + dr, c0 + dc, dark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    if (fixed[6]![i] === 0) setFixed(6, i, i % 2 === 0);
    if (fixed[i]![6] === 0) setFixed(i, 6, i % 2 === 0);
  }

  // Dark module
  setFixed(size - 8, 8, true);

  // Reserve format info strips
  for (let i = 0; i <= 8; i += 1) {
    if (fixed[8]![i] === 0) setFixed(8, i, false);
    if (fixed[i]![8] === 0) setFixed(i, 8, false);
  }
  for (let i = 0; i < 8; i += 1) {
    if (fixed[8]![size - 1 - i] === 0) setFixed(8, size - 1 - i, false);
    if (fixed[size - 1 - i]![8] === 0) setFixed(size - 1 - i, 8, false);
  }

  // Reserve and write Version info for >= 7
  if (spec.ver >= 7) {
    const vBits = computeVersionBits(spec.ver);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((vBits >>> i) & 1) === 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      setFixed(r, c, dark);
      setFixed(c, r, dark);
    }
  }

  // Build data bit stream + codewords
  const codewords = encodeCodewords(bytes, spec);
  const streamBits: number[] = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b -= 1) {
      streamBits.push((cw >>> b) & 1);
    }
  }

  // Place data bits in zig-zag order into unreserved modules
  const dataGrid = Array.from({ length: size }, () => new Uint8Array(size));
  let bitIdx = 0;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = col - dc;
        if (fixed[r]![c] !== 0) continue;
        const bit = bitIdx < streamBits.length ? streamBits[bitIdx]! : 0;
        bitIdx += 1;
        dataGrid[r]![c] = bit;
      }
    }
    upward = !upward;
  }

  // Select mask with minimal penalty score (rules N1 + N3 + N4 heuristic for fast clean selection)
  let bestModules: boolean[][] | null = null;
  let bestPenalty = Infinity;

  for (let mask = 0; mask < 8; mask += 1) {
    const fmt = computeFormatBits(mask);
    const grid = Array.from({ length: size }, (_, r) =>
      Array.from({ length: size }, (_, c) => {
        const fx = fixed[r]![c]!;
        if (fx === 2) return true;
        if (fx === 1) return false;
        const bit = dataGrid[r]![c]! === 1;
        return maskCondition(mask, r, c) ? !bit : bit;
      }),
    );

    // Apply format bits (bit 0 = LSB at (0,8) & (8,size-1); bit 14 = MSB at (8,0) & (size-1,8))
    for (let bit = 0; bit < 15; bit += 1) {
      const dark = ((fmt >>> bit) & 1) === 1;
      if (bit < 6) {
        grid[bit]![8] = dark;
      } else if (bit === 6) {
        grid[7]![8] = dark;
      } else if (bit === 7) {
        grid[8]![8] = dark;
      } else if (bit === 8) {
        grid[8]![7] = dark;
      } else {
        grid[8]![14 - bit] = dark;
      }

      if (bit < 8) {
        grid[8]![size - 1 - bit] = dark;
      } else {
        grid[size - 15 + bit]![8] = dark;
      }
    }

    // Score penalty (N1 horizontal/vertical runs + N2 2x2 blocks + N4 balance)
    let penalty = 0;
    let darkCount = 0;
    for (let r = 0; r < size; r += 1) {
      let runRow = 1;
      let runCol = 1;
      for (let c = 0; c < size; c += 1) {
        if (grid[r]![c]) darkCount += 1;
        if (c > 0) {
          if (grid[r]![c] === grid[r]![c - 1]) runRow += 1;
          else {
            if (runRow >= 5) penalty += 3 + (runRow - 5);
            runRow = 1;
          }
          if (grid[c]![r] === grid[c - 1]![r]) runCol += 1;
          else {
            if (runCol >= 5) penalty += 3 + (runCol - 5);
            runCol = 1;
          }
        }
        if (r < size - 1 && c < size - 1) {
          const b = grid[r]![c];
          if (b === grid[r]![c + 1] && b === grid[r + 1]![c] && b === grid[r + 1]![c + 1]) {
            penalty += 3;
          }
        }
      }
      if (runRow >= 5) penalty += 3 + (runRow - 5);
      if (runCol >= 5) penalty += 3 + (runCol - 5);
    }
    const pct = (darkCount * 100) / (size * size);
    penalty += Math.floor(Math.abs(pct - 50) / 5) * 10;

    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestModules = grid;
    }
  }

  return bestModules ? { size, modules: bestModules } : null;
}

export interface QrCodeSvgProps {
  value: string;
  sizePx?: number;
  label?: string;
}

export function QrCodeSvg({ value, sizePx = 200, label }: QrCodeSvgProps) {
  const matrix = buildMatrix(value);
  if (!matrix) {
    return (
      <div className="rounded border-2 border-non-veg-red bg-danger-soft px-3 py-2 text-xs font-bold text-dark-espresso">
        QR payload too long to encode
      </div>
    );
  }

  const quiet = 4;
  const viewSize = matrix.size + quiet * 2;
  let path = '';
  for (let r = 0; r < matrix.size; r += 1) {
    for (let c = 0; c < matrix.size; c += 1) {
      if (matrix.modules[r]![c]) {
        path += `M${c + quiet} ${r + quiet}h1v1h-1z`;
      }
    }
  }

  return (
    <svg
      width={sizePx}
      height={sizePx}
      viewBox={`0 0 ${viewSize} ${viewSize}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={label ?? 'Doorstep UPI QR Code'}
      className="block rounded border-2 border-dark-espresso bg-crisp-white"
    >
      <rect width={viewSize} height={viewSize} fill="#FFFFFF" />
      <path d={path} fill="#302314" />
    </svg>
  );
}
