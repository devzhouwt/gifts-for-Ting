import { defineConfig } from 'vite';

// base: './' 让产物用相对路径引用资源，GitHub Pages 的项目站（/repo/）和根站都能直接跑，
// 不必在改仓库名时同步改 base。
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        // three 很少变动，单独成 chunk 后改业务代码不会让用户重新下载它。
        manualChunks: { three: ['three'] },
      },
    },
  },
});
