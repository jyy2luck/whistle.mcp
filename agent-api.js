function createAgentApi(upstreamApi, { requestCgi, useUpstream = false }) {
  const fetchPluginList = useUpstream ? upstreamApi.plugins.getList : () => requestCgi('plugins/list');
  async function getPluginList() {
    try {
      return await fetchPluginList();
    } catch (error) {
      if (error?.statusCode !== 500 && error !== 'Bad response (500)') {
        throw error;
      }
      // shortcut: Whistle 2.10.15 can fail here on fresh storage. Remove after the fixed minimum version is available.
      const [{ list }, { plugins }] = await Promise.all([
        requestCgi('plugins/status'), requestCgi('plugins/get-plugins')
      ]);
      return list.map((item) => ({ ...plugins[`${item.name}:`], ...item }));
    }
  }

  if (useUpstream) {
    return { ...upstreamApi, requestCgi, plugins: { ...upstreamApi.plugins, getList: getPluginList } };
  }

  // The public Agent API discovers the CLI's default instance instead of accepting an explicit URL.
  const post = (path, body) => requestCgi(path, { body });
  const get = (path, query) => requestCgi(path, { query });
  const flag = (enabled) => enabled ? '1' : '0';
  const toggle = (path, key, enabled) => post(path, { [key]: flag(enabled) });
  const selectRule = (path, name) => post(path, { name }).then(({ ec }) => ec === 0);
  const setPlugin = (name, disabled) => post('plugins/disable-plugin', { name, disabled: flag(disabled) }).then(({ exists }) => exists);

  return {
    requestCgi,
    utils: upstreamApi.utils,
    getRootCA: () => requestCgi('rootca', { raw: true }),
    isEnabledHTTPS: () => get('is-enabled-https').then(({ enabled }) => enabled),
    setEnableHTTPS: (enabled) => toggle('intercept-https-connects', 'interceptHttpsConnects', enabled),
    createFile: (data) => post('temp/create', Buffer.isBuffer(data) ? { base64: data.toString('base64') } : { value: data })
      .then(({ filepath }) => filepath),
    getFile: (filename) => get('temp/get', { filename }).then(({ value }) => value),
    network: {
      getStatus: () => get('status'),
      getSessions: (options) => post('sessions', typeof options === 'string' ? { subUrl: options } : options || {}),
      getFrames: (options) => post('frames', typeof options === 'string' ? { reqId: options } : options)
    },
    rules: {
      getStatus: () => get('rules/status'),
      turnOn: () => toggle('rules/disable-all-rules', 'disabledAllRules', false),
      turnOff: () => toggle('rules/disable-all-rules', 'disabledAllRules', true),
      isMultiSelect: () => get('rules/is-multi-select').then(({ multiSelect }) => multiSelect),
      setMultiSelect: (enabled) => toggle('rules/allow-multiple-choice', 'allowMultipleChoice', enabled),
      setLaterFirst: (enabled) => toggle('rules/enable-back-rules-first', 'backRulesFirst', enabled),
      getList: () => get('rules/list').then(({ list }) => list.map(({ name, data, selected }) =>
        ({ name, value: data || '', selected }))),
      get: (name) => get('rules/value', { name }).then(({ value }) => value),
      add: (name, value, { selected, addToTop }) => post('rules/add', { name, value, selected, addToTop }),
      select: (name) => selectRule('rules/select2', name),
      unselect: (name) => selectRule('rules/unselect2', name),
      moveToTop: (name) => selectRule('rules/move-top', name)
    },
    values: {
      getList: () => get('values/list').then(({ list }) => list.map(({ name, data }) => ({ name, value: data || '' }))),
      get: (key) => get('values/value', { key }).then(({ value }) => value),
      add: (name, value) => post('values/add', { name, value })
    },
    plugins: {
      getStatus: () => get('plugins/status'),
      getList: getPluginList,
      get: (name) => get('plugins/plugin', { name }).then(({ plugin }) => plugin),
      turnOn: () => toggle('plugins/disable-all-plugins', 'disabledAllPlugins', false),
      turnOff: () => toggle('plugins/disable-all-plugins', 'disabledAllPlugins', true),
      select: (name) => setPlugin(name, false),
      unselect: (name) => setPlugin(name, true)
    }
  };
}

module.exports = { createAgentApi };
