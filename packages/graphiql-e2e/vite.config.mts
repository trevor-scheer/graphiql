import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import babel from '@rolldown/plugin-babel';
import { defineConfig, type Alias } from 'vite';
import type { PluginOptions as ReactCompilerConfig } from 'babel-plugin-react-compiler';
import { reactCompilerConfig as $reactCompilerConfig } from '../graphiql-react/vite.config.mjs';

const reactCompilerConfig: Partial<ReactCompilerConfig> = {
  ...$reactCompilerConfig,
  sources(filename) {
    return filename.includes(`packages${path.sep}graphiql-e2e${path.sep}src`);
  },
};

export default defineConfig(({ mode }) => {
  if (mode !== 'source' && mode !== 'built') {
    throw new Error(
      'Run Vite with either `--mode source` or `--mode built` in graphiql-e2e.',
    );
  }

  const serverPort = process.env.GRAPHIQL_E2E_PORT || 8080;
  const aliases: Alias[] = [
    {
      find: /^graphiql\/style\.css$/,
      replacement: fileURLToPath(
        new URL(
          mode === 'source'
            ? '../graphiql/src/style.css'
            : '../graphiql/dist/style.css',
          import.meta.url,
        ),
      ),
    },
    {
      find: /^graphiql\/setup-workers\/vite$/,
      replacement: fileURLToPath(
        new URL(
          mode === 'source'
            ? '../graphiql/src/setup-workers/vite.ts'
            : '../graphiql/dist/setup-workers/vite.js',
          import.meta.url,
        ),
      ),
    },
    {
      find: /^graphiql$/,
      replacement: fileURLToPath(
        new URL(
          mode === 'source'
            ? '../graphiql/src/index.ts'
            : '../graphiql/dist/index.js',
          import.meta.url,
        ),
      ),
    },
  ];

  return {
    base: mode === 'built' ? '/e2e/' : '/',
    build: {
      assetsDir: 'assets',
      outDir: 'dist',
      sourcemap: true,
    },
    optimizeDeps: {
      entries: ['src/e2e.ts'],
    },
    resolve: {
      alias: aliases,
      // Use the app's React for workspace packages and the compiler runtime.
      dedupe: ['react', 'react-dom'],
    },
    server: {
      open: false,
      proxy: {
        '/graphql': `http://localhost:${serverPort}`,
        '/resources': `http://localhost:${serverPort}`,
        '/subscriptions': {
          target: `ws://localhost:${serverPort}`,
          ws: true,
        },
      },
    },
    plugins: [
      react(),
      babel({
        include: /\.[jt]sx?(?:$|\?)/,
        presets: [reactCompilerPreset(reactCompilerConfig)],
      }),
    ],
    worker: {
      format: 'es',
    },
  };
});
