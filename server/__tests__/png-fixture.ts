import { deflateSync } from 'node:zlib';
import { pngChunkCrc } from '../../src/core/png';

function chunk(type: string, contents: Buffer): Buffer {
  const data = Buffer.concat([Buffer.from(type), contents]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(contents.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(pngChunkCrc(data));
  return Buffer.concat([length, data, crc]);
}

export function fixturePng(width: number, height: number, shade = 0, idat?: Buffer): string {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const scanlines = Buffer.alloc((width + 1) * height, shade);
  for (let offset = 0; offset < scanlines.length; offset += width + 1) scanlines[offset] = 0;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', idat ?? deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}
