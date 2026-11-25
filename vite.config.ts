import { defineConfig, loadEnv } from 'vite';
import { handleApiRequest } from './server/api.js';
import { PEGS_APP_VERSION } from './shared/pegs-state.js';

export default defineConfig(({ mode }) => {
  Object.assign(process.env, loadEnv(mode, process.cwd(), ''));
  return {
    plugins: [
      {
        name: 'pegs-app-version',
        transformIndexHtml(html) {
          return html.replace(/__PEGS_APP_VERSION__/g, PEGS_APP_VERSION);
        }
      },
      {
        name: 'devtree-api',
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            if (!req.url?.startsWith('/api/')) return next();
            handleApiRequest(req, res).catch(next);
          });
        }
      }
    ]
  };
});
