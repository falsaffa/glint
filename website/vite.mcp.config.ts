import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/*
 * Builds the page that AI apps show charts with, from src/mcp, into one file:
 * dist/mcp/chart.html. The apps' sandbox loads nothing from anywhere, so its
 * script and styles are written into the page. See
 * docs/specs/20261223221943-charts-in-ai-apps.md.
 */

/** The page has the server's answer in place of the analysis itself, which the sandbox wouldn't run. */
const withoutAnalysis: Plugin = {
  name: 'without-analysis',
  enforce: 'pre',
  resolveId(source, importer) {
    return source === './engine' && importer?.includes('/src/charts/analyze/') ? this.resolve('/src/mcp/engine.ts') : null;
  },
};

const oneFile: Plugin = {
  name: 'one-file',
  generateBundle: {
    // After Vite's own steps, which finish the script.
    order: 'post',
    handler(_, bundle) {
      let script = '';
      let styles = '';
      for (const [name, file] of Object.entries(bundle)) {
        if (file.type === 'chunk') {
          script += file.code;
        } else if (name.endsWith('.css')) {
          styles += String(file.source);
        } else {
          this.error(`${name} can't be written into the page. Leave it out, or make it part of the script.`);
        }
        delete bundle[name];
      }
      if (/\bimport\s*\(|__VITE_/.test(script)) {
        this.error('The page would load more of its script, which the sandbox refuses, or its script isn’t finished.');
      }
      // Inside a script, these would end it, or hide its end.
      script = script.replaceAll('</script', '<\\/script').replaceAll('<!--', '<\\!--');
      styles = styles.replaceAll('</style', '<\\/style');
      this.emitFile({
        type: 'asset',
        fileName: 'chart.html',
        source: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Glint chart</title>
<style>${styles}</style>
</head>
<body>
<div id="root"></div>
<script type="module">${script}</script>
</body>
</html>
`,
      });
    },
  },
};

export default defineConfig({
  plugins: [withoutAnalysis, react(), oneFile],
  // The website's icons, which an app's sandbox has no use for.
  publicDir: false,
  build: {
    outDir: 'dist/mcp',
    emptyOutDir: true,
    cssCodeSplit: false,
    modulePreload: false,
    // One page rather than many, so Vite's advice about large files doesn't apply.
    chunkSizeWarningLimit: 4000,
    rolldownOptions: { input: 'src/mcp/main.tsx', output: { codeSplitting: false } },
  },
});
