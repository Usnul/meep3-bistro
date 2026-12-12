// @woosh/gltf2mtf ships JavaScript without declarations; this is the part of its library API the bake uses.
declare module '@woosh/gltf2mtf' {
  export interface Gltf2MtfOptions {
    inputs: string[];
    out: string;
    textures?: string;
    optimize?: boolean;
    images?: 'avif' | 'copy';
  }
  export function gltf2mtf(options: Gltf2MtfOptions): Promise<unknown>;
}
