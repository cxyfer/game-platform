/**
 * 確定性亂數：sfc32。狀態是 4 個 uint32，可以 JSON 序列化並存在遊戲 state 內（ADR-0002）。
 * 引擎只能透過 state 內的 RngState 取得亂數，不得呼叫 Math.random。
 */
export interface RngState {
  s: [number, number, number, number];
}

export interface Rng {
  /** [0, 2^32) 的整數 */
  u32(): number;
  /** [0, 1) */
  float(): number;
  /** [0, n) 的整數 */
  int(n: number): number;
  pick<T>(xs: readonly T[]): T;
  /** 回傳新陣列，不修改輸入 */
  shuffle<T>(xs: readonly T[]): T[];
  state: RngState;
}

function mix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

export function rngStateFromSeed(seed: Uint8Array): RngState {
  const s: [number, number, number, number] = [0x9e3779b9, 0x243f6a88, 0xb7e15162, 0x3c6ef372];
  for (let i = 0; i < seed.length; i++) {
    const k = i & 3;
    s[k] = mix32((s[k]! ^ seed[i]!) + Math.imul(i + 1, 0x85ebca6b));
  }
  const st: RngState = { s };
  const r = makeRng(st);
  for (let i = 0; i < 16; i++) r.u32();
  return st;
}

/** 回傳的 Rng 會就地修改傳入的 state */
export function makeRng(state: RngState): Rng {
  const st = state.s;
  const u32 = (): number => {
    let a = st[0], b = st[1], c = st[2], d = st[3];
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    st[0] = a >>> 0;
    st[1] = b >>> 0;
    st[2] = c >>> 0;
    st[3] = d >>> 0;
    return t >>> 0;
  };
  const float = () => u32() / 4294967296;
  const int = (n: number) => {
    if (!Number.isInteger(n) || n <= 0) throw new Error(`rng.int: bad n ${n}`);
    return Math.floor(float() * n);
  };
  return {
    u32,
    float,
    int,
    pick: <T>(xs: readonly T[]) => {
      if (xs.length === 0) throw new Error('rng.pick: empty');
      return xs[int(xs.length)]!;
    },
    shuffle: <T>(xs: readonly T[]) => {
      const a = xs.slice();
      for (let i = a.length - 1; i > 0; i--) {
        const j = int(i + 1);
        [a[i], a[j]] = [a[j]!, a[i]!];
      }
      return a;
    },
    state,
  };
}

/** 方便測試與 bot：直接由整數種子建立 */
export function rngFromInt(n: number): Rng {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, n);
  return makeRng(rngStateFromSeed(bytes));
}

export function seedFromString(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}
