import type { BuildOptions, Metafile } from 'esbuild';

export const NOTICES_FILE: string;
export function esbuildOptions(outdir: string): BuildOptions & { metafile: true };
export function thirdPartyNotices(metafile: Pick<Metafile, 'inputs'>, baseDir?: string): string;
export function build(outdir: string): Promise<void>;
