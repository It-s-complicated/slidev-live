export function restrictPreview(options) {
  options.data.config.editor = false;
  options.data.config.mcp = false;
  options.data.config.wakeLock = false;
  options.data.config.drawings.persist = false;
  // resolveOptions computed these before our embedding policy changed the config.
  options.utils.define.__SLIDEV_FEATURE_EDITOR__ = 'false';
  options.utils.define.__SLIDEV_FEATURE_WAKE_LOCK__ = 'false';
  return options;
}

export function readOnlySourcePreview() {
  return {
    name: 'source-poc:read-only-source',
    enforce: 'pre',
    configResolved(config) {
      // Slidev 53 registers this disk-writing WS hook even when its editor is disabled.
      const writer = config.plugins.find(function (plugin) { return plugin.name === 'slidev:monaco-write'; });
      if (writer) writer.configureServer = undefined;
    },
    configureServer(vite) {
      vite.middlewares.use(function (request, response, next) {
        const path = new URL(request.url, 'http://localhost').pathname;
        if (!['GET', 'HEAD'].includes(request.method) || path.startsWith('/__mcp')) {
          response.writeHead(403).end('Edit through the source authority');
          return;
        }
        next();
      });
    },
  };
}
