import react from '@vitejs/plugin-react';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { brotliCompressSync } from 'node:zlib';
import { defineConfig, type Plugin } from 'vite';

/** Writes sw.js with the exact files a desk needs offline. The 3D page is left out: a clinic never opens it. */
function serviceWorker(): Plugin {
  return {
    name: 'turnwise-service-worker',
    apply: 'build',
    // Last, because Vite first removes chunks that held only CSS. One missing file would stop the whole install.
    generateBundle: { order: 'post', handler(_options, bundle) {
      const files = Object.keys(bundle).filter((f) => /\.(js|css|woff2)$/.test(f) && !/landing|scene|demo|three|gsap|network|latin-ext/i.test(f)).map((f) => `/${f}`);
      const source = readFileSync(new URL('./src/sw.js', import.meta.url), 'utf8');
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: source.replace('self.__FILES__', JSON.stringify(files)) });
    } },
  };
}

/** Asks for the font together with the page, so text does not change its width a moment later. */
const preloadFont: Plugin = {
  name: 'turnwise-preload-font',
  apply: 'build',
  transformIndexHtml: { order: 'post', handler(_html, { bundle }) {
    const font = Object.keys(bundle ?? {}).find((f) => /latin-latin-wdth.*\.woff2$/.test(f));
    return font ? [{ tag: 'link', attrs: { rel: 'preload', as: 'font', type: 'font/woff2', href: `/${font}`, crossorigin: '' }, injectTo: 'head' }] : [];
  } },
};

/** Vercel compresses by itself. This is for our own server, which sends the ready-made .br file. */
const brotli: Plugin = {
  name: 'turnwise-brotli',
  apply: 'build',
  writeBundle({ dir }) {
    for (const file of readdirSync(dir!, { recursive: true, encoding: 'utf8' })) {
      if (/\.(js|css|html|svg)$/.test(file)) writeFileSync(`${dir}/${file}.br`, brotliCompressSync(readFileSync(`${dir}/${file}`)));
    }
  },
};

/** The shared preview is one folder of files with no icons or manifest of its own. */
const previewHead: Plugin = {
  name: 'turnwise-preview-head',
  transformIndexHtml: (html) => html
    .replace(/<link rel="(manifest|icon|apple-touch-icon)".*?>\n/g, '')
    .replace('</title>', '</title>\n<meta name="claude:search" content="Turnwise, a clinic queue app. A dark, cinematic landing page where scrolling moves a 3D camera from a crowded waiting room, over a city at night, to a phone that says when to leave. It also has a working demo with two reception desks and one patient, where the internet can be switched off.">'),
};

export default defineConfig(({ mode }) => {
  // "preview" is a server-less build of the landing page and demo, used for sharing a link.
  const preview = mode === 'preview';
  return {
    base: preview ? './' : '/',
    define: { __PREVIEW__: JSON.stringify(preview) },
    plugins: [react(), ...(preview ? [previewHead] : [preloadFont, serviceWorker(), brotli])],
    publicDir: preview ? false : 'public',
    server: { host: true, port: 5173, proxy: { '/api': 'http://localhost:3000' } },
    build: { outDir: preview ? 'dist-preview' : 'dist', emptyOutDir: true, assetsInlineLimit: 0, chunkSizeWarningLimit: 900 },
  };
});
