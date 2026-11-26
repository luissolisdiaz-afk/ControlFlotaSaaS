/**
 * Escritor ZIP mínimo (método STORE, sin compresión) que va escribiendo a un stream.
 * Las fotos JPEG/PNG ya vienen comprimidas, así que comprimir de nuevo no ahorra espacio y
 * solo gasta CPU. Sin dependencias: usa `zlib.crc32` (Node ≥ 22.2). Límite: 4 GB y 65 535
 * archivos (sin ZIP64), de sobra para las evidencias de un checklist.
 */
import type { Writable } from 'node:stream';
import { once } from 'node:events';
import { crc32 } from 'node:zlib';

const MAX_ZIP_BYTES = 0xffff_fffe;

export class ZipWriter {
  private offset = 0;
  private readonly central: Buffer[] = [];
  private count = 0;
  private readonly names = new Set<string>();

  constructor(private readonly out: Writable) {}

  /** Agrega un archivo. Nombres repetidos reciben un sufijo " (2)", " (3)"… */
  async add(name: string, data: Buffer, modified = new Date()): Promise<void> {
    const fileName = Buffer.from(this.unique(name), 'utf8');
    if (this.offset + data.length + fileName.length + 30 > MAX_ZIP_BYTES || this.count >= 0xffff) throw new Error('ZIP demasiado grande');
    const crc = crc32(data) >>> 0;
    const { time, date } = dosDateTime(modified);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // versión necesaria
    local.writeUInt16LE(0x0800, 6); // bit 11: nombres en UTF-8
    local.writeUInt16LE(0, 8); // STORE
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(fileName.length, 26);
    local.writeUInt16LE(0, 28);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(time, 12);
    header.writeUInt16LE(date, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(fileName.length, 28);
    header.writeUInt32LE(this.offset, 42);
    this.central.push(header, fileName);

    await this.write(local);
    await this.write(fileName);
    await this.write(data);
    this.count++;
  }

  /** Escribe el directorio central y cierra el stream. */
  async finish(): Promise<void> {
    const start = this.offset;
    for (const b of this.central) await this.write(b);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.count, 8);
    end.writeUInt16LE(this.count, 10);
    end.writeUInt32LE(this.offset - start, 12);
    end.writeUInt32LE(start, 16);
    await this.write(end);
    this.out.end();
  }

  private async write(chunk: Buffer) {
    this.offset += chunk.length;
    if (!this.out.write(chunk)) await once(this.out, 'drain');
  }

  private unique(name: string): string {
    let candidate = name;
    for (let i = 2; this.names.has(candidate.toLowerCase()); i++) {
      const dot = name.lastIndexOf('.');
      candidate = dot > 0 ? `${name.slice(0, dot)} (${i})${name.slice(dot)}` : `${name} (${i})`;
    }
    this.names.add(candidate.toLowerCase());
    return candidate;
  }
}

function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** Nombre de archivo seguro: sin separadores de ruta ni caracteres de control. */
export function safeFileName(value: string, max = 80): string {
  return (
    value
      .normalize('NFC')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max)
      .trim() || 'archivo'
  );
}
