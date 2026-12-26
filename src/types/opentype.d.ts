/** The few parts of opentype.js the label editor uses. */
declare module 'opentype.js' {
  export interface Path {
    toPathData(decimals?: number): string;
  }
  export interface TextOptions {
    kerning?: boolean;
    /** Extra space after each letter, in em. */
    letterSpacing?: number;
  }
  export interface Font {
    unitsPerEm: number;
    ascender: number;
    descender: number;
    charToGlyphIndex(char: string): number;
    getPath(text: string, x: number, y: number, size: number, options?: TextOptions): Path;
    getAdvanceWidth(text: string, size: number, options?: TextOptions): number;
  }
  export function parse(buffer: ArrayBuffer): Font;
}
