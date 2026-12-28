/**
 * Reads the parts of an .onnx file Forge needs without loading its weights, and
 * writes the few nodes it adds. ONNX is a protobuf ModelProto; field numbers are
 * from onnx.proto3.
 */

export class DamagedGraph extends Error {}

const VARINT = 0;
const FIXED64 = 1;
const BYTES = 2;
const FIXED32 = 5;

interface Field {
  field: number;
  /** A varint's value. Zero for the other kinds. */
  value: number;
  /** Where the field begins, its tag included. */
  at: number;
  /** Where its content begins and ends. */
  start: number;
  end: number;
}

const WINDOW = 1 << 16;

/** A file read a window at a time, so skipping a weight costs nothing. */
export class BlobReader {
  private readonly blob: Blob;
  private from = 0;
  private window = new Uint8Array();

  constructor(blob: Blob) {
    this.blob = blob;
  }

  async bytes(start: number, end: number): Promise<Uint8Array> {
    if (end > this.blob.size || end < start) throw new DamagedGraph("a field runs past the end of the file");
    if (start < this.from || end > this.from + this.window.length) {
      this.window = new Uint8Array(await this.blob.slice(start, Math.max(end, start + WINDOW)).arrayBuffer());
      this.from = start;
    }
    return this.window.subarray(start - this.from, end - this.from);
  }

  async text(start: number, end: number): Promise<string> {
    return new TextDecoder().decode(await this.bytes(start, end));
  }

  /** The value, and where the next byte is. Beyond 2^53 only the size of the number matters here. */
  private async varint(at: number): Promise<[number, number]> {
    let value = 0;
    for (let i = 0; i < 10; i++) {
      const [byte] = await this.bytes(at + i, at + i + 1);
      value += (byte & 0x7f) * 2 ** (7 * i);
      if (byte < 0x80) return [value, at + i + 1];
    }
    throw new DamagedGraph("a number doesn't end");
  }

  async *fields(start: number, end: number): AsyncGenerator<Field> {
    let at = start;
    while (at < end) {
      const [tag, content] = await this.varint(at);
      const field = Math.floor(tag / 8);
      const wire = tag % 8;
      let found: Field;
      if (wire === VARINT) {
        const [value, next] = await this.varint(content);
        found = { field, value, at, start: content, end: next };
      } else if (wire === BYTES) {
        const [length, from] = await this.varint(content);
        found = { field, value: 0, at, start: from, end: from + length };
      } else if (wire === FIXED32 || wire === FIXED64) {
        found = { field, value: 0, at, start: content, end: content + (wire === FIXED32 ? 4 : 8) };
      } else throw new DamagedGraph(`a field of kind ${wire}`);
      if (field === 0 || found.end > end) throw new DamagedGraph("a field runs past its message");
      yield found;
      at = found.end;
    }
  }
}

function varint(value: number): number[] {
  const out: number[] = [];
  do {
    const low = value % 128;
    value = Math.floor(value / 128);
    out.push(value > 0 ? low + 128 : low);
  } while (value > 0);
  return out;
}

const int = (field: number, value: number) => [...varint(field * 8 + VARINT), ...varint(value)];
export const lengthPrefix = (field: number, length: number) => [...varint(field * 8 + BYTES), ...varint(length)];
const message = (field: number, content: readonly number[]) => [...lengthPrefix(field, content.length), ...content];
const text = (field: number, value: string) => message(field, [...new TextEncoder().encode(value)]);

export const FLOAT = 1;

type Attribute = { name: string } & ({ int: number } | { ints: readonly number[] });
/** AttributeProto.type: INT is 2, INTS is 7. */
const attribute = (a: Attribute) =>
  message(5, [...text(1, a.name), ...("int" in a ? [...int(3, a.int), ...int(20, 2)] : [...a.ints.flatMap((n) => int(8, n)), ...int(20, 7)])]);

/** A GraphProto.node, without a name: a name could be one the graph has already. */
export const node = (op: string, inputs: readonly string[], output: string, ...attributes: Attribute[]) =>
  message(1, [...inputs.flatMap((name) => text(1, name)), ...text(2, output), ...text(4, op), ...attributes.flatMap(attribute)]);

/** A GraphProto.initializer of floats. */
export const constant = (name: string, dims: readonly number[], values: readonly number[]) =>
  message(5, [...dims.flatMap((d) => int(1, d)), ...int(2, FLOAT), ...text(8, name), ...message(9, [...new Uint8Array(new Float32Array(values).buffer)])]);

/** A float input (field 11) or output (field 12) of the graph. A string names a size that varies. */
export const tensor = (field: 11 | 12, name: string, dims: readonly (number | string)[]) =>
  message(field, [...text(1, name), ...message(2, message(1, [...int(1, FLOAT), ...message(2, dims.flatMap((d) => message(1, typeof d === "string" ? text(2, d) : int(1, d))))]))]);
