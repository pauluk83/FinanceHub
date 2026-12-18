/**
 * Read the text out of a PDF statement, with no library and no network.
 *
 * A bank statement PDF is a set of objects: fonts, pages, and compressed
 * content streams that draw text with `Tj`/`TJ`. This module inflates those
 * streams, maps each glyph code back to a character through the font's
 * `ToUnicode` table when the PDF has one, and puts the text back in reading
 * order. It draws nothing and keeps nothing: the bytes are read once, on this
 * device.
 *
 * It is honest about its limits. A scanned statement is a picture with no text
 * layer, and comes back with `scanned: true` so the page can say so.
 */

export interface PdfText {
  /** One entry per drawn line, in reading order. */
  lines: string[];
  /** The same text with newlines, for a caller that wants it whole. */
  text: string;
  pages: number;
  /** True when the PDF has pages but no readable text (a scan or a picture). */
  scanned: boolean;
}

/** A page's font name to its glyph map, as the content stream refers to it. */
type FontMaps = Map<string, GlyphMap>;

interface GlyphMap {
  /** Hex code (as the PDF writes it) to the characters it stands for. */
  map: Map<string, string>;
  /** True when codes are two bytes, which Identity-H fonts use. */
  twoByte: boolean;
  /** Glyph code to its width in 1/1000 em, when the font prints its widths. */
  widths?: Map<string, number>;
  /** The width for a code the font does not list. */
  defaultWidth: number;
}

const EMPTY_MAP: GlyphMap = { map: new Map(), twoByte: false, defaultWidth: 0 };

/** Byte-for-byte string, so a regex index is also a byte offset. */
function latin1(bytes: Uint8Array): string {
  let text = '';
  const step = 8192;
  for (let index = 0; index < bytes.length; index += step) {
    text += String.fromCharCode(...bytes.subarray(index, index + step));
  }
  return text;
}

/** Inflate a stream; `null` when the bytes are not a deflate stream we can read. */
async function inflate(bytes: Uint8Array, raw: boolean): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined' || bytes.length === 0) return null;
  try {
    const stream = new DecompressionStream(raw ? 'deflate-raw' : 'deflate');
    const writer = stream.writable.getWriter();
    // Start reading before the write, so neither side can block on the other, and
    // keep the read side's failure handled here: a stream that is not deflate
    // rejects on both sides, and an unhandled rejection would crash the page.
    const read = new Response(stream.readable).arrayBuffer().catch(() => null);
    // A plain ArrayBuffer-backed view: the stream's writer will not take a view
    // that might sit on a SharedArrayBuffer.
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    try {
      await writer.write(copy);
      await writer.close();
    } catch {
      // The read side carries the reason; the wait below then yields null.
    }
    const buffer = await read;
    return buffer ? new Uint8Array(buffer) : null;
  } catch {
    return null;
  }
}

/** A PDF string escape: `\(`, `\\`, `\n`, `\ddd`, and a line continuation. */
function unescapePdfString(body: string): Uint8Array {
  const out: number[] = [];
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char !== '\\') {
      out.push(body.charCodeAt(index) & 0xff);
      continue;
    }
    const next = body[index + 1];
    index += 1;
    if (next === undefined) break;
    if (next === 'n') out.push(10);
    else if (next === 'r') out.push(13);
    else if (next === 't') out.push(9);
    else if (next === 'b') out.push(8);
    else if (next === 'f') out.push(12);
    else if (next === '\n') continue;
    else if (next === '\r') {
      if (body[index + 1] === '\n') index += 1;
    } else if (/[0-7]/.test(next)) {
      // Up to three octal digits, with the first already read.
      let digits = next;
      while (digits.length < 3 && /[0-7]/.test(body[index + 1] ?? '')) {
        index += 1;
        digits += body[index];
      }
      out.push(parseInt(digits, 8) & 0xff);
    } else out.push(next.charCodeAt(0) & 0xff);
  }
  return new Uint8Array(out);
}

function hexBytes(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, '');
  const even = clean.length % 2 === 0 ? clean : `${clean}0`;
  const out = new Uint8Array(even.length / 2);
  for (let index = 0; index < out.length; index += 1) {
    out[index] = parseInt(even.slice(index * 2, index * 2 + 2), 16) || 0;
  }
  return out;
}

/** Bytes to text: UTF-8 when they are valid UTF-8, else one byte per character. */
function bytesToText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    let text = '';
    for (const byte of bytes) text += String.fromCharCode(byte);
    return text;
  }
}

/** The glyph codes a string's bytes stand for, in the font's own numbering. */
function glyphCodes(bytes: Uint8Array, glyphs: GlyphMap | null): string[] {
  const codes: string[] = [];
  if (glyphs?.twoByte) {
    for (let index = 0; index + 1 < bytes.length; index += 2) {
      codes.push(((bytes[index] << 8) | bytes[index + 1]).toString(16).toUpperCase().padStart(4, '0'));
    }
    return codes;
  }
  for (const byte of bytes) codes.push(byte.toString(16).toUpperCase().padStart(2, '0'));
  return codes;
}

/** One font's codes read through its map, trying two bytes and then one. */
function decodeWithCodes(bytes: Uint8Array, glyphs: GlyphMap): string {
  if (glyphs.twoByte) {
    let text = '';
    for (const code of glyphCodes(bytes, glyphs)) {
      text += glyphs.map.get(code) ?? glyphs.map.get(code.replace(/^0+/, '') || '0') ?? '';
    }
    if (text) return text;
  }
  let text = '';
  for (const byte of bytes) {
    const code = byte.toString(16).toUpperCase().padStart(2, '0');
    // A two-byte font whose codes this map does not hold gives nothing, rather
    // than a run of invisible control characters.
    text += glyphs.map.get(code) ?? (glyphs.twoByte ? '' : String.fromCharCode(byte));
  }
  return text;
}

/**
 * A string's text. The font's own map comes first; a map from elsewhere in the
 * file is tried when that one holds none of the codes, as some PDFs put a page's
 * fonts on the pages node and not on the page.
 */
function decodeBytes(bytes: Uint8Array, glyphs: GlyphMap | null, fallback: GlyphMap = EMPTY_MAP): string {
  for (const candidate of [glyphs, fallback]) {
    if (!candidate || candidate.map.size === 0) continue;
    const text = decodeWithCodes(bytes, candidate);
    if (text) return text;
  }
  return bytesToText(bytes);
}

/** `beginbfchar`/`beginbfrange` to a code-to-text map. */
export function parseToUnicode(cmapText: string): GlyphMap {
  const map = new Map<string, string>();
  let twoByte = false;
  const codeWidth = () => { twoByte = true; };

  for (const block of cmapText.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) {
    if (/<[0-9A-Fa-f]{4}>/.test(block[1] ?? '')) codeWidth();
  }

  for (const block of cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of (block[1] ?? '').matchAll(/<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>/g)) {
      const code = pair[1].replace(/\s+/g, '').toUpperCase();
      if (code.length >= 4) codeWidth();
      map.set(code, utf16ToString(hexBytes(pair[2])));
    }
  }

  for (const block of cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const body = block[1] ?? '';
    // `<start> <end> <dst>` steps the destination one character at a time.
    for (const range of body.matchAll(/<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>/g)) {
      const start = parseInt(range[1].replace(/\s+/g, ''), 16);
      const end = parseInt(range[2].replace(/\s+/g, ''), 16);
      const width = range[1].replace(/\s+/g, '').length;
      const destination = range[3].replace(/\s+/g, '');
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 65535) continue;
      if (width >= 4) codeWidth();
      const base = parseInt(destination.slice(-4) || '0', 16);
      for (let code = start; code <= end; code += 1) {
        const key = code.toString(16).toUpperCase().padStart(width, '0');
        map.set(key, String.fromCharCode(base + (code - start)));
      }
    }
    // `<start> <end> [<dst> <dst> ...]` lists each destination.
    for (const range of body.matchAll(/<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>\s*\[([\s\S]*?)\]/g)) {
      const start = parseInt(range[1].replace(/\s+/g, ''), 16);
      const width = range[1].replace(/\s+/g, '').length;
      if (width >= 4) codeWidth();
      let offset = 0;
      for (const destination of (range[3] ?? '').matchAll(/<([0-9A-Fa-f\s]+)>/g)) {
        const key = (start + offset).toString(16).toUpperCase().padStart(width, '0');
        map.set(key, utf16ToString(hexBytes(destination[1])));
        offset += 1;
      }
    }
  }

  return { map, twoByte, defaultWidth: 0 };
}

function utf16ToString(bytes: Uint8Array): string {
  let text = '';
  for (let index = 0; index + 1 < bytes.length; index += 2) {
    text += String.fromCharCode((bytes[index] << 8) | bytes[index + 1]);
  }
  return text;
}

/** One token from a content stream, in the order the stream wrote it. */
type Token =
  | { kind: 'string'; bytes: Uint8Array }
  | { kind: 'array'; items: Array<{ kind: 'string'; bytes: Uint8Array } | { kind: 'number'; value: number }> }
  | { kind: 'name'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'operator'; value: string };

/** Walk a content stream into operands and operators. */
export function tokeniseContent(text: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  const readString = (quote: string): Uint8Array => {
    let body = '';
    let depth = 1;
    index += 1;
    while (index < text.length) {
      const char = text[index];
      if (char === '\\') {
        body += char + (text[index + 1] ?? '');
        index += 2;
        continue;
      }
      if (char === quote) {
        depth -= 1;
        index += 1;
        if (depth === 0) break;
        continue;
      }
      if (char === '(') depth += 1;
      body += char;
      index += 1;
    }
    return unescapePdfString(body);
  };
  const readArray = () => {
    const items: Array<{ kind: 'string'; bytes: Uint8Array } | { kind: 'number'; value: number }> = [];
    index += 1;
    while (index < text.length) {
      const char = text[index];
      if (char === ']') { index += 1; break; }
      if (char === '(') { items.push({ kind: 'string', bytes: readString(')') }); continue; }
      if (char === '<' && text[index + 1] !== '<') {
        const end = text.indexOf('>', index);
        const hex = end === -1 ? '' : text.slice(index + 1, end);
        index = end === -1 ? text.length : end + 1;
        items.push({ kind: 'string', bytes: hexBytes(hex) });
        continue;
      }
      const number = /^[-+]?\d*\.?\d+/.exec(text.slice(index, index + 24));
      if (number) {
        items.push({ kind: 'number', value: Number(number[0]) });
        index += number[0].length;
        continue;
      }
      index += 1;
    }
    return items;
  };

  while (index < text.length) {
    const char = text[index];
    if (char === '%' ) {
      const end = text.indexOf('\n', index);
      index = end === -1 ? text.length : end + 1;
      continue;
    }
    if (/\s/.test(char)) { index += 1; continue; }
    if (char === '(') { tokens.push({ kind: 'string', bytes: readString(')') }); continue; }
    if (char === '<' && text[index + 1] !== '<') {
      const end = text.indexOf('>', index);
      const hex = end === -1 ? '' : text.slice(index + 1, end);
      index = end === -1 ? text.length : end + 1;
      tokens.push({ kind: 'string', bytes: hexBytes(hex) });
      continue;
    }
    if (char === '[') { tokens.push({ kind: 'array', items: readArray() }); continue; }
    if (char === '/') {
      const name = /^\/[^\s/[\]()<>{}%]*/.exec(text.slice(index));
      const value = name ? name[0].slice(1) : '';
      index += name ? name[0].length : 1;
      tokens.push({ kind: 'name', value });
      continue;
    }
    const number = /^[-+]?\d*\.?\d+/.exec(text.slice(index, index + 24));
    if (number) {
      tokens.push({ kind: 'number', value: Number(number[0]) });
      index += number[0].length;
      continue;
    }
    const operator = /^[A-Za-z'"*]+/.exec(text.slice(index, index + 12));
    if (operator) {
      tokens.push({ kind: 'operator', value: operator[0] });
      index += operator[0].length;
      continue;
    }
    index += 1;
  }
  return tokens;
}

/** One matrix from a content stream, as `cm`, `Tm` and `Td` write it. */
type Matrix = { a: number; b: number; c: number; d: number; e: number; f: number };

const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** The matrix that applies `m` first and `n` after it. */
function multiply(m: Matrix, n: Matrix): Matrix {
  return {
    a: m.a * n.a + m.b * n.c,
    b: m.a * n.b + m.b * n.d,
    c: m.c * n.a + m.d * n.c,
    d: m.c * n.b + m.d * n.d,
    e: m.e * n.a + m.f * n.c + n.e,
    f: m.e * n.b + m.f * n.d + n.f,
  };
}

/** Six numbers as a matrix; `null` when the stream did not give six. */
function matrixOf(numbers: Array<{ kind: 'number'; value: number }>): Matrix | null {
  const values = numbers.slice(-6).map((entry) => entry.value);
  if (values.length < 6 || values.some((value) => !Number.isFinite(value))) return null;
  const [a, b, c, d, e, f] = values;
  return { a, b, c, d, e, f };
}

/** How much a matrix scales a drawing; 1 when it scales nothing readable. */
function scaleOf(matrix: Matrix): number {
  return Math.hypot(matrix.a, matrix.b) || Math.hypot(matrix.c, matrix.d) || 1;
}

/**
 * Read a content stream in reading order. A vertical move, or one of the line
 * operators, starts a new line; a horizontal gap becomes a space so columns stay
 * apart instead of running together.
 *
 * Text is placed by the page matrix and the text matrix together. A PDF may move
 * each block with `cm` and leave `Tm` at the origin, or set a small `Tm` scale
 * over a large font size; either way the positions below are the page's own, so
 * rows and columns keep their distance.
 */
export function contentToLines(text: string, fonts: FontMaps | null, fallback: GlyphMap = EMPTY_MAP): string[] {
  const lines: string[] = [];
  let line = '';
  let current: GlyphMap = fonts?.get('') ?? fallback;
  let ctm: Matrix = IDENTITY;
  let tm: Matrix = IDENTITY;
  const stack: Matrix[] = [];
  let lastY: number | null = null;
  let lastX: number | null = null;
  // Where the last string ended, in page space. A PDF that draws one more run of
  // the same word moves by exactly that advance, so it needs no space.
  let lastEnd: number | null = null;
  let fontSize = 0;
  let hScale = 1;
  // True once the text object has said where it draws; a text object that never
  // says sits at its page matrix's own place.
  let positioned = false;
  let operands: Token[] = [];

  const place = () => multiply(ctm, tm);

  const endLine = () => {
    const clean = line.replace(/\s+$/g, '');
    if (clean.trim()) lines.push(clean);
    line = '';
  };
  /** The width of a drawn string in page space, or `null` when the font has none. */
  const advance = (bytes: Uint8Array): number | null => {
    if (!current.widths || fontSize <= 0) return null;
    let units = 0;
    for (const code of glyphCodes(bytes, current)) units += current.widths.get(code) ?? current.defaultWidth;
    return (units / 1000) * fontSize * hScale * scaleOf(place());
  };
  const append = (bytes: Uint8Array) => {
    if (!positioned) {
      positioned = true;
      atTextMatrix();
    }
    line += decodeBytes(bytes, current, fallback);
    const drawn = lastX === null ? null : advance(bytes);
    lastEnd = drawn === null || lastX === null ? null : lastX + drawn;
  };
  // A jump to the right on the same line is a new column, so keep the words
  // apart. The first string after a line break is not a gap.
  const spaceIfGap = (x: number, scale: number) => {
    const measured = lastEnd !== null && fontSize > 0 ? x - lastEnd > fontSize * 0.15 * scale : null;
    const gap = measured ?? (lastX === null ? x > 2 : x - lastX > 2);
    if (gap && line && !/\s$/.test(line)) line += ' ';
    lastX = x;
    lastEnd = null;
  };
  const moved = (x: number, y: number, scale: number) => {
    if (lastY !== null && Math.abs(y - lastY) > 0.5) {
      endLine();
      lastX = null;
      lastEnd = null;
    } else if (lastY !== null) {
      spaceIfGap(x, scale);
    }
    lastY = y;
    lastX = x;
  };
  const atTextMatrix = () => {
    positioned = true;
    const page = place();
    moved(page.e, page.f, scaleOf(page));
  };

  for (const token of tokeniseContent(text)) {
    if (token.kind !== 'operator') { operands.push(token); continue; }
    const op = token.value;
    const numbers = operands.filter((entry) => entry.kind === 'number') as Array<{ kind: 'number'; value: number }>;
    if (op === 'Tf') {
      const name = [...operands].reverse().find((entry) => entry.kind === 'name') as { kind: 'name'; value: string } | undefined;
      current = (name && fonts?.get(name.value)) || fallback;
      fontSize = Math.abs(numbers[0]?.value ?? 0);
    } else if (op === 'Tz' && numbers.length >= 1) {
      hScale = (numbers[0].value || 100) / 100;
    } else if (op === 'q') {
      stack.push(ctm);
    } else if (op === 'Q') {
      ctm = stack.pop() ?? IDENTITY;
    } else if (op === 'cm' && numbers.length >= 6) {
      const added = matrixOf(numbers);
      if (added) ctm = multiply(added, ctm);
    } else if (op === 'BT') {
      tm = IDENTITY;
      positioned = false;
    } else if (op === 'Tm' && numbers.length >= 6) {
      const set = matrixOf(numbers);
      if (set) {
        tm = set;
        atTextMatrix();
      }
    } else if ((op === 'Td' || op === 'TD') && numbers.length >= 2) {
      const dx = numbers[numbers.length - 2].value;
      const dy = numbers[numbers.length - 1].value;
      tm = multiply({ a: 1, b: 0, c: 0, d: 1, e: dx, f: dy }, tm);
      atTextMatrix();
    } else if (op === 'T*') {
      endLine();
      lastX = null;
      lastEnd = null;
    } else if (op === 'Tj') {
      const value = operands.find((entry) => entry.kind === 'string') as { kind: 'string'; bytes: Uint8Array } | undefined;
      if (value) append(value.bytes);
    } else if (op === "'" || op === '"') {
      endLine();
      lastX = null;
      lastEnd = null;
      const value = [...operands].reverse().find((entry) => entry.kind === 'string') as
        { kind: 'string'; bytes: Uint8Array } | undefined;
      if (value) append(value.bytes);
    } else if (op === 'TJ') {
      const array = operands.find((entry) => entry.kind === 'array') as
        { kind: 'array'; items: Array<{ kind: 'string'; bytes: Uint8Array } | { kind: 'number'; value: number }> } | undefined;
      for (const item of array?.items ?? []) {
        if (item.kind === 'string') append(item.bytes);
        else if (item.value <= -200 && line && !/\s$/.test(line)) line += ' ';
      }
      // A kern inside the array moved the pen by an amount this reader does not
      // follow, so the plain gap rule takes over again after it.
      lastEnd = null;
    }
    operands = [];
  }
  endLine();
  return lines;
}

interface PdfObject {
  dict: string;
  stream: Uint8Array | null;
  /** Decoded stream bytes, filled on demand. */
  data?: Uint8Array | null;
  /** Decoded stream text, filled on demand. */
  text?: string | null;
}

/** Read every `n 0 obj` in the file, kept as text plus its raw stream bytes. */
function readObjects(source: string, bytes: Uint8Array): Map<number, PdfObject> {
  const objects = new Map<number, PdfObject>();
  const pattern = /(\d+)\s+\d+\s+obj\b/g;
  let match = pattern.exec(source);
  while (match) {
    const id = Number(match[1]);
    const bodyStart = pattern.lastIndex;
    const endobj = source.indexOf('endobj', bodyStart);
    const bodyEnd = endobj === -1 ? source.length : endobj;
    const body = source.slice(bodyStart, bodyEnd);
    const streamAt = /\bstream\r?\n/.exec(body);
    let stream: Uint8Array | null = null;
    if (streamAt) {
      const dataStart = bodyStart + streamAt.index + streamAt[0].length;
      const dataEnd = source.indexOf('endstream', dataStart);
      stream = bytes.subarray(dataStart, dataEnd === -1 ? bodyEnd : dataEnd);
    }
    objects.set(id, { dict: streamAt ? body.slice(0, streamAt.index) : body, stream });
    match = pattern.exec(source);
  }
  return objects;
}

async function objectData(object: PdfObject | undefined): Promise<Uint8Array | null> {
  if (!object) return null;
  if (object.data !== undefined) return object.data;
  if (!object.stream) { object.data = null; return null; }
  let data: Uint8Array | null = object.stream;
  if (/\/FlateDecode/.test(object.dict)) {
    // The bytes between `stream` and `endstream` can carry one or two line
    // endings after the deflate data; zlib reports those as trailing junk, so a
    // trimmed retry is tried before giving up on the stream.
    for (const trim of [0, 1, 2]) {
      const slice = trim ? object.stream.subarray(0, object.stream.length - trim) : object.stream;
      data = (await inflate(slice, false)) ?? (await inflate(slice, true));
      if (data) break;
    }
  }
  object.data = data;
  return data;
}

async function objectText(object: PdfObject | undefined): Promise<string | null> {
  if (!object) return null;
  if (object.text !== undefined) return object.text;
  const data = await objectData(object);
  object.text = data ? latin1(data) : null;
  return object.text;
}

/** Follow `12 0 R` one level, or accept an inline dictionary. */
function resolveDict(value: string, objects: Map<number, PdfObject>): string {
  const ref = /^\s*(\d+)\s+\d+\s+R/.exec(value);
  if (ref) return objects.get(Number(ref[1]))?.dict ?? '';
  return value;
}

/** The `<< ... >>` that follows a key, by brace counting. */
function subDict(dict: string, key: string): string {
  const at = dict.indexOf(`/${key}`);
  if (at === -1) return '';
  const start = dict.indexOf('<<', at);
  if (start === -1) return '';
  let depth = 0;
  for (let index = start; index < dict.length - 1; index += 1) {
    if (dict.startsWith('<<', index)) { depth += 1; index += 1; continue; }
    if (dict.startsWith('>>', index)) {
      depth -= 1;
      index += 1;
      if (depth === 0) return dict.slice(start, index + 1);
    }
  }
  return '';
}

/** `/W [ ... ]` of a CID font: `code [w ...]` runs, then `first last w` runs. */
function cidWidths(dict: string): { widths?: Map<string, number>; defaultWidth: number } {
  const dw = /\/DW\s+([\d.]+)/.exec(dict);
  const defaultWidth = dw ? Number(dw[1]) : 1000;
  const at = dict.indexOf('/W');
  const open = at === -1 ? -1 : dict.indexOf('[', at);
  if (open === -1) return { defaultWidth };
  let depth = 0;
  let end = open;
  for (; end < dict.length; end += 1) {
    if (dict[end] === '[') depth += 1;
    else if (dict[end] === ']') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const tokens = dict.slice(open + 1, end).match(/\[|\]|[-\d.]+/g) ?? [];
  const widths = new Map<string, number>();
  const key = (code: number) => code.toString(16).toUpperCase().padStart(4, '0');
  for (let index = 0; index < tokens.length; index += 1) {
    const first = Number(tokens[index]);
    if (!Number.isFinite(first)) continue;
    if (tokens[index + 1] === '[') {
      let code = first;
      let next = index + 2;
      while (next < tokens.length && tokens[next] !== ']') {
        const width = Number(tokens[next]);
        if (Number.isFinite(width)) widths.set(key(code), width);
        code += 1;
        next += 1;
      }
      index = next;
      continue;
    }
    const last = Number(tokens[index + 1]);
    const width = Number(tokens[index + 2]);
    if (!Number.isFinite(last) || !Number.isFinite(width) || last < first || last - first > 65535) continue;
    for (let code = first; code <= last; code += 1) widths.set(key(code), width);
    index += 2;
  }
  return { widths: widths.size ? widths : undefined, defaultWidth };
}

/** `/Widths [ ... ]` of a simple font, one width per character code. */
function simpleWidths(dict: string): { widths?: Map<string, number>; defaultWidth: number } {
  const missing = /\/MissingWidth\s+([\d.]+)/.exec(dict);
  const defaultWidth = missing ? Number(missing[1]) : 500;
  const first = /\/FirstChar\s+(\d+)/.exec(dict);
  const list = /\/Widths\s*\[([^\]]*)\]/.exec(dict);
  if (!first || !list) return { defaultWidth };
  const widths = new Map<string, number>();
  let code = Number(first[1]);
  for (const value of list[1].match(/[-\d.]+/g) ?? []) {
    const width = Number(value);
    if (Number.isFinite(width)) widths.set(code.toString(16).toUpperCase().padStart(2, '0'), width);
    code += 1;
  }
  return { widths: widths.size ? widths : undefined, defaultWidth };
}

/**
 * The letters of an embedded TrueType font, as glyph id to character. A CID font
 * with no `ToUnicode` table still carries this, and it is the only way to read
 * such a page instead of a run of invisible codes.
 */
export function trueTypeLetters(font: Uint8Array): Map<string, string> | null {
  if (font.length < 32) return null;
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const tables = view.getUint16(4);
  if (!Number.isFinite(tables) || tables === 0 || tables > 512) return null;
  let cmapAt = -1;
  for (let index = 0; index < tables; index += 1) {
    const at = 12 + index * 16;
    if (at + 16 > font.length) return null;
    const tag = String.fromCharCode(font[at], font[at + 1], font[at + 2], font[at + 3]);
    if (tag === 'cmap') cmapAt = view.getUint32(at + 8);
  }
  if (cmapAt < 0 || cmapAt + 4 > font.length) return null;
  const count = view.getUint16(cmapAt + 2);
  let best = -1;
  for (let index = 0; index < count; index += 1) {
    const at = cmapAt + 4 + index * 8;
    if (at + 8 > font.length) break;
    const platform = view.getUint16(at);
    const encoding = view.getUint16(at + 2);
    const offset = cmapAt + view.getUint32(at + 4);
    if (offset >= font.length) continue;
    // A full Unicode table beats the 8-bit one, so keep looking for it.
    if (platform === 3 && encoding === 10) { best = offset; break; }
    if (platform === 0 || (platform === 3 && encoding === 1)) best = offset;
  }
  if (best < 0) return null;

  const map = new Map<string, string>();
  const put = (glyph: number, code: number) => {
    if (glyph <= 0) return;
    const key = glyph.toString(16).toUpperCase().padStart(4, '0');
    if (!map.has(key)) map.set(key, String.fromCodePoint(code));
  };
  const format = view.getUint16(best);
  if (format === 4) {
    const segments = view.getUint16(best + 6) / 2;
    const endAt = best + 14;
    const startAt = endAt + segments * 2 + 2;
    const deltaAt = startAt + segments * 2;
    const rangeAt = deltaAt + segments * 2;
    if (segments === 0 || rangeAt + segments * 2 > font.length) return null;
    for (let segment = 0; segment < segments; segment += 1) {
      const start = view.getUint16(startAt + segment * 2);
      const end = view.getUint16(endAt + segment * 2);
      const delta = view.getInt16(deltaAt + segment * 2);
      const rangeOffset = view.getUint16(rangeAt + segment * 2);
      for (let code = start; code <= end && code !== 0xffff; code += 1) {
        if (rangeOffset === 0) {
          put((code + delta) & 0xffff, code);
          continue;
        }
        const at = rangeAt + segment * 2 + rangeOffset + (code - start) * 2;
        if (at + 2 > font.length) continue;
        const raw = view.getUint16(at);
        if (raw !== 0) put((raw + delta) & 0xffff, code);
      }
    }
  } else if (format === 12) {
    const groups = view.getUint32(best + 12);
    if (groups === 0 || groups > 20000) return null;
    for (let index = 0; index < groups; index += 1) {
      const at = best + 16 + index * 12;
      if (at + 12 > font.length) break;
      const start = view.getUint32(at);
      const end = view.getUint32(at + 4);
      const firstGlyph = view.getUint32(at + 8);
      if (end < start || end - start > 65535) continue;
      for (let code = start; code <= end; code += 1) put(firstGlyph + (code - start), code);
    }
  } else {
    return null;
  }
  return map.size ? map : null;
}

/** A CID font's letters, read from its embedded font file. */
async function cidLetters(objects: Map<number, PdfObject>, descendantId: number): Promise<Map<string, string> | null> {
  const descendant = objects.get(descendantId)?.dict ?? '';
  const descriptor = /\/FontDescriptor\s+(\d+)\s+\d+\s+R/.exec(descendant);
  const descriptorDict = descriptor ? objects.get(Number(descriptor[1]))?.dict ?? '' : descendant;
  const file = /\/FontFile2\s+(\d+)\s+\d+\s+R/.exec(descriptorDict);
  if (!file) return null;
  const data = await objectData(objects.get(Number(file[1])));
  return data ? trueTypeLetters(data) : null;
}

/** Every font in a page's `/Font` dictionary, with its glyph map and widths. */
async function pageFonts(resources: string, objects: Map<number, PdfObject>): Promise<FontMaps> {
  const fonts: FontMaps = new Map();
  const fontDict = subDict(resources, 'Font');
  for (const entry of fontDict.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) {
    const font = objects.get(Number(entry[2]));
    if (!font) continue;
    const toUnicode = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(font.dict);
    const cmap = toUnicode ? await objectText(objects.get(Number(toUnicode[1]))) : null;
    const glyphs: GlyphMap = cmap ? parseToUnicode(cmap) : { map: new Map(), twoByte: false, defaultWidth: 0 };
    // A CID font keeps its widths in the descendant font it points at.
    const descendant = /\/DescendantFonts\s*\[\s*(\d+)\s+\d+\s+R/.exec(font.dict);
    const measured = descendant
      ? cidWidths(objects.get(Number(descendant[1]))?.dict ?? '')
      : simpleWidths(font.dict);
    glyphs.widths = measured.widths;
    glyphs.defaultWidth = measured.defaultWidth;
    if (!cmap && descendant) {
      const letters = await cidLetters(objects, Number(descendant[1]));
      if (letters) {
        glyphs.map = letters;
        glyphs.twoByte = true;
      }
    }
    fonts.set(entry[1], glyphs);
  }
  return fonts;
}

/** The concatenated content streams of one page. */
async function pageContent(dict: string, objects: Map<number, PdfObject>): Promise<string> {
  const at = dict.indexOf('/Contents');
  if (at === -1) return '';
  const tail = dict.slice(at + 9, at + 200);
  const single = /^\s*(\d+)\s+\d+\s+R/.exec(tail);
  const ids = single ? [Number(single[1])] : [...tail.matchAll(/(\d+)\s+\d+\s+R/g)].map((entry) => Number(entry[1]));
  const parts: string[] = [];
  for (const id of ids) {
    const text = await objectText(objects.get(id));
    if (text && /\b(Tj|TJ|Td|Tm)\b/.test(text)) parts.push(text);
  }
  return parts.join('\n');
}

/**
 * Extract the text of a PDF. Pages are read with their own fonts; if the page
 * tree cannot be read (some PDF 1.5 files keep it inside an object stream) every
 * content-like stream is read with a merged glyph map instead, which still
 * recovers most statements.
 */
/** Every `ToUnicode` map in the file, merged: the last resort for an unknown font. */
async function mergedGlyphs(objects: Map<number, PdfObject>): Promise<GlyphMap> {
  const merged: GlyphMap = { map: new Map(), twoByte: false, defaultWidth: 0 };
  for (const object of objects.values()) {
    const text = await objectText(object);
    if (!text || !/beginbfchar|beginbfrange/.test(text)) continue;
    const parsed = parseToUnicode(text);
    for (const [code, value] of parsed.map) if (!merged.map.has(code)) merged.map.set(code, value);
    merged.twoByte = merged.twoByte || parsed.twoByte;
  }
  return merged;
}

/** A page's `/Resources`, which some PDFs keep on the pages node above the page. */
async function pageResources(dict: string, objects: Map<number, PdfObject>): Promise<string> {
  let current = dict;
  for (let depth = 0; depth < 4; depth += 1) {
    const reference = /\/Resources\s+(\d+)\s+\d+\s+R/.exec(current);
    if (reference) return objects.get(Number(reference[1]))?.dict ?? '';
    const own = subDict(current, 'Resources');
    if (own) return resolveDict(own, objects);
    const parent = /\/Parent\s+(\d+)\s+\d+\s+R/.exec(current);
    if (!parent) return '';
    current = objects.get(Number(parent[1]))?.dict ?? '';
    if (!current) return '';
  }
  return '';
}

export async function extractPdfText(bytes: Uint8Array): Promise<PdfText> {
  const source = latin1(bytes);
  if (!source.startsWith('%PDF')) {
    return { lines: [], text: '', pages: 0, scanned: false };
  }
  const objects = readObjects(source, bytes);

  const pageIds = [...objects.entries()]
    .filter(([, object]) => /\/Type\s*\/Page\b/.test(object.dict) && !/\/Type\s*\/Pages\b/.test(object.dict))
    .map(([id]) => id);

  // Read every letter table in the file first, so a page whose own fonts cannot
  // be resolved still gets its letters mapped.
  const merged = await mergedGlyphs(objects);
  const lines: string[] = [];
  if (pageIds.length > 0) {
    for (const id of pageIds) {
      const page = objects.get(id);
      if (!page) continue;
      const resources = await pageResources(page.dict, objects);
      const fonts = await pageFonts(resources, objects);
      const content = await pageContent(page.dict, objects);
      if (content) lines.push(...contentToLines(content, fonts, merged));
    }
  }

  if (lines.length === 0) {
    // No page tree, or pages with no readable text: try every stream that looks
    // like drawing instructions, with the merged map.
    const fonts: FontMaps = new Map();
    for (const object of objects.values()) {
      const text = await objectText(object);
      if (!text || text.length < 20) continue;
      if (!/\b(BT|Tj|TJ)\b/.test(text)) continue;
      lines.push(...contentToLines(text, fonts, merged));
    }
  }

  const pages = Math.max(pageIds.length, countPages(source));
  const text = lines.join('\n');
  return { lines, text, pages, scanned: text.trim().length === 0 };
}

function countPages(source: string): number {
  const count = /\/Type\s*\/Pages\b[\s\S]{0,400}?\/Count\s+(\d+)/.exec(source);
  const value = count ? Number(count[1]) : 0;
  return Number.isFinite(value) && value > 0 ? value : 0;
}
