import { describe, expect, it } from 'vitest';
import { toInt16, wavHeader } from '../src/encode';

describe('recording files', () => {
  it('turns float samples into 16-bit ones, clipping anything past full scale', () => {
    expect(Array.from(toInt16(new Float32Array([0, 1, -1, 0.5, 2, -3])))).toEqual([0, 32767, -32768, 16384, 32767, -32768]);
  });

  it('writes a mono 16-bit WAV header with the right sizes', () => {
    const v = new DataView(wavHeader(44100, 44100));
    const text = (at: number, n: number): string => String.fromCharCode(...Array.from({ length: n }, (_, i) => v.getUint8(at + i)));
    expect(text(0, 4)).toBe('RIFF');
    expect(text(8, 4)).toBe('WAVE');
    expect(text(36, 4)).toBe('data');
    expect(v.getUint32(4, true)).toBe(36 + 88200);
    expect(v.getUint16(22, true)).toBe(1); // mono
    expect(v.getUint32(24, true)).toBe(44100);
    expect(v.getUint16(34, true)).toBe(16);
    expect(v.getUint32(40, true)).toBe(88200);
  });
});
