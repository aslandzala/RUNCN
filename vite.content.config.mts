import { defineConfig } from 'vite';
import { resolve } from 'path';
import { homedir } from 'os';

// Separate build for content scripts. They must be self-contained IIFE
// files because Manifest V3 content scripts load as classic scripts,
// not ES modules. The page script (refined-prun.ts) is built separately
// by vite.config.mts as an ES module and injected via <script type="module">.

const srcDir = resolve(__dirname, 'src');
// 与 vite.config.mts 保持同一输出目录（Windows 本地走工作区外，CI 用项目内 dist）。
const outDir =
  process.env.RUNCN_OUT_DIR ??
  (process.platform === 'win32'
    ? resolve(homedir(), '.runcn-build', 'refined-prun')
    : resolve(__dirname, 'dist'));

export default defineConfig({
  resolve: {
    alias: {
      '@src': srcDir,
      '~': resolve(srcDir, 'assets'),
    },
  },
  publicDir: false,
  build: {
    outDir,
    emptyOutDir: false,
    sourcemap: false,
    minify: false,
    rollupOptions: {
      input: {
        'refined-prun-startup': resolve(srcDir, 'refined-prun-startup.ts'),
      },
      external: ['chrome'],
      output: {
        format: 'iife',
        entryFileNames: '[name].js',
      },
    },
  },
  define: {
    'process.env.NODE_ENV': `"${process.env.NODE_ENV}"`,
  },
});
