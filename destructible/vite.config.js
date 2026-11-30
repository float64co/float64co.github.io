// `npm run build` writes ./index.html: one self-contained file that can be hosted anywhere.
const singleFile = {
  name: 'single-file',
  enforce: 'post',
  generateBundle(_, bundle) {
    const html = bundle['index.html'];
    const scripts = Object.values(bundle).filter((f) => f.type === 'chunk');
    if (scripts.length !== 1) this.error(`expected one script, got ${scripts.length}`);
    const [script] = scripts;
    const code = script.code.replace(/<\/script/gi, '<\\/script');
    // Replacer functions, so "$" in the bundle is left alone.
    html.source = html.source
      .replace(/\s*<script type="module"[^>]*><\/script>/, () => '')
      .replace('</body>', () => `<script type="module">\n${code}</script>\n</body>`);
    delete bundle[script.fileName];
  },
};

export default {
  root: 'src',
  base: './',
  plugins: [singleFile],
  build: {
    outDir: '..',
    emptyOutDir: false, // outDir is the project folder: never wipe it
    target: 'es2022',
    modulePreload: false,
    chunkSizeWarningLimit: 6000,
  },
};
