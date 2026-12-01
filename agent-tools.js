const { z } = require('zod');

const readOnly = { readOnlyHint: true };
const setting = { idempotentHint: true };

module.exports = function(register, request, api) {
  const enabled = z.boolean();
  const name = z.string().min(1).max(128);

  register('whistle_status', 'Get the selected Whistle instance, version, and storage name.', {},
    () => api.network.getStatus(), readOnly);
  register('whistle_https_get', 'Get the HTTPS capture setting.', {},
    async () => ({ enabled: await api.isEnabledHTTPS() }), readOnly);
  register('whistle_https_set', 'Enable or disable HTTPS capture for this Whistle instance.', { enabled }, async (args) => {
    await api.setEnableHTTPS(args.enabled);
    const actual = await api.isEnabledHTTPS();
    if (actual !== args.enabled) {
      throw new Error('HTTPS capture setting did not change');
    }
    return { enabled: actual };
  }, setting);

  register('whistle_ca_get', 'Read the public Whistle root CA certificate.', {}, async () => {
    const cert = await api.getRootCA();
    const text = cert.toString('utf8');
    if (!text.startsWith('-----BEGIN CERTIFICATE-----')) {
      return { encoding: 'base64', certificate: cert.toString('base64') };
    }
    return { encoding: 'pem', certificate: text };
  }, readOnly);

  register('whistle_temp_create', 'Save text or base64 bytes to Whistle temporary storage.', {
    content: z.string().max(1024 * 1024),
    encoding: z.enum(['utf8', 'base64']).default('utf8')
  }, async ({ content, encoding }) => {
    const data = Buffer.from(content, encoding);
    if (encoding === 'base64' && data.toString('base64') !== content) {
      throw new Error('Expected valid padded base64');
    }
    const path = await api.createFile(data);
    if (!path) {
      throw new Error('Whistle did not create a temporary file');
    }
    return { path };
  });
  register('whistle_temp_get', 'Read a Whistle temporary file by its returned path.', {
    path: z.string().regex(/^temp\/(?:[a-f0-9]{64}|blank)$/)
  }, async ({ path }) => {
    const content = await api.getFile(path);
    if (typeof content !== 'string') {
      throw new Error('Whistle temporary file was not found');
    }
    return { content };
  }, readOnly);

  register('whistle_plugins_status', 'Get the global and per-plugin status.', {},
    () => api.plugins.getStatus(), readOnly);
  register('whistle_plugins_list', 'List installed Whistle plugins.', {},
    () => api.plugins.getList(), readOnly);
  register('whistle_plugin_get', 'Read a Whistle plugin by name.', { name }, async ({ name }) => {
    const plugin = await api.plugins.get(name);
    if (!plugin) {
      throw new Error('Whistle plugin was not found');
    }
    return plugin;
  }, readOnly);
  register('whistle_plugins_set_enabled', 'Enable or disable all Whistle plugins.', { enabled }, async (args) => {
    await (args.enabled ? api.plugins.turnOn() : api.plugins.turnOff());
    return api.plugins.getStatus();
  }, setting);
  register('whistle_plugin_set_enabled', 'Enable or disable an installed Whistle plugin.', { name, enabled },
    async ({ name, enabled }) => {
      const exists = await (enabled ? api.plugins.select(name) : api.plugins.unselect(name));
      if (!exists) {
        throw new Error('Whistle plugin was not found');
      }
      return api.plugins.getStatus();
    }, setting);
};
