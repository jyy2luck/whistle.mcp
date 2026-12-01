const { Script } = require('node:vm');
const { z } = require('zod');

const scriptName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const valueNamePattern = /^mcp-script\.([a-z0-9][a-z0-9_-]{0,63})\.js$/;
const protocolByPhase = {
  request: 'reqScript',
  response: 'resScript',
  frame: 'frameScript'
};
const phaseByProtocol = {
  reqScript: 'request',
  resScript: 'response',
  frameScript: 'frame'
};
// shortcut: host-scoped URL patterns only, use the Rules tools for regex or filters.
const pattern = z.string().max(2048).regex(
  /^[$^]?(?:(?:https?|wss?|tunnel):\/\/|\/\/)?(?:[\w*.-]*[A-Za-z0-9][\w*.-]*|\[[\dA-Fa-f:]+\])(?::[\d*]+)?(?:[/?][^\s#\\]*)?$/,
  'Use a Whistle URL pattern that includes a hostname, without spaces or filters'
);
const binding = z.object({
  phase: z.enum(['request', 'response', 'frame']),
  pattern
});
const readOnly = { readOnlyHint: true };

function scriptNames(name) {
  return { name, valueName: `mcp-script.${name}.js`, ruleName: `MCP script: ${name}` };
}

function marker(valueName) {
  return `# Managed by whistle.mcp (${valueName})`;
}

function readBindings(rule, { ruleName, valueName }) {
  if (!rule) {
    return [];
  }
  const [header, ...lines] = rule.value.trim().split(/\r?\n/);
  if (header !== marker(valueName) || !lines.length) {
    throw new Error(`Rule ${ruleName} is already in use or was edited outside the script tools`);
  }
  return lines.map(line => {
    const match = /^(\S+) (reqScript|resScript|frameScript):\/\/\{([^}]+)\}$/.exec(line);
    if (!match || match[3] !== valueName || !pattern.safeParse(match[1]).success) {
      throw new Error(`Rule ${ruleName} was edited outside the script tools`);
    }
    return { pattern: match[1], phase: phaseByProtocol[match[2]] };
  });
}

function references(rules, valueName, selectedOnly) {
  const entries = [
    { name: 'Default', data: rules.defaultRules, selected: !rules.defaultRulesIsDisabled },
    ...rules.list
  ];
  // shortcut: check stored local rules, ask callers to check imported or plugin-generated rules.
  return entries.filter(entry => (!selectedOnly || entry.selected) &&
    typeof entry.data === 'string' && entry.data.includes(`{${valueName}}`)
  ).map(entry => entry.name);
}

module.exports = function registerScriptTools(register, request) {
  async function getSource(valueName) {
    const result = await request('values/value', { query: { key: valueName } });
    return result.value;
  }

  async function getRule(ruleName) {
    const result = await request('rules/value', { query: { name: ruleName } });
    return result.value;
  }

  register('whistle_script_list', 'List named native Whistle scripts and their rule selection state.', {}, async () => {
    const [values, rules] = await Promise.all([request('values/list'), request('rules/status')]);
    const ruleByName = new Map(rules.list.map(rule => [rule.name, rule]));
    const scripts = [];
    for (const value of values.list) {
      const match = valueNamePattern.exec(value.name);
      if (match) {
        const names = scriptNames(match[1]);
        const rule = ruleByName.get(names.ruleName);
        scripts.push({ ...names, bound: Boolean(rule), selected: Boolean(rule?.selected) });
      }
    }
    return { scripts, rulesDisabled: rules.disabled };
  }, readOnly);

  register('whistle_script_get', 'Read a named native Whistle script and its bindings.', {
    name: scriptName
  }, async ({ name }) => {
    const names = scriptNames(name);
    const [source, rule] = await Promise.all([getSource(names.valueName), getRule(names.ruleName)]);
    return {
      ...names,
      source: typeof source === 'string' ? source : null,
      bindings: readBindings(rule, names),
      selected: Boolean(rule?.selected)
    };
  }, readOnly);

  register('whistle_script_save', 'Save a native Whistle JavaScript source file in Values. Syntax is checked without executing it. Confirm updates to source referenced by selected rules with allowActiveUpdate.', {
    name: scriptName,
    source: z.string().min(1).max(256 * 1024),
    allowActiveUpdate: z.boolean().optional()
  }, async ({ name, source, allowActiveUpdate }) => {
    const names = scriptNames(name);
    const normalized = source.trim();
    if (!normalized) {
      throw new Error('Script source is empty');
    }
    new Script(`(function(){\n${normalized}\n})()`, { filename: names.valueName });
    const previous = await getSource(names.valueName);
    if (previous === source) {
      return { ...names, saved: true };
    }
    if (!allowActiveUpdate) {
      const selected = references(await request('rules/list'), names.valueName, true);
      if (selected.length) {
        throw new Error(`Selected rules reference this script (${selected.join(', ')}). Disable those rules or set allowActiveUpdate.`);
      }
    }
    await request('values/add', { body: { name: names.valueName, value: source } });
    if (await getSource(names.valueName) !== source) {
      throw new Error('Whistle did not save the script source');
    }
    return { ...names, saved: true };
  });

  register('whistle_script_bind', 'Set request, response or frame bindings in a dedicated Whistle rule file. Disable that rule before changing its bindings. Use an empty bindings array to remove the rule file.', {
    name: scriptName,
    bindings: z.array(binding).max(32)
  }, async ({ name, bindings }) => {
    const names = scriptNames(name);
    const rule = await getRule(names.ruleName);
    readBindings(rule, names);
    const lines = [...new Set(bindings.map(({ phase, pattern }) =>
      `${pattern} ${protocolByPhase[phase]}://{${names.valueName}}`
    ))];
    const value = lines.length ? [marker(names.valueName), ...lines].join('\n') : null;
    if ((rule?.value ?? null) === value) {
      return { ...names, bindings: readBindings(rule, names), selected: Boolean(rule?.selected) };
    }
    if (rule?.selected) {
      throw new Error('Disable the script rule before changing its bindings');
    }
    if (value === null) {
      await request('rules/remove', { body: { name: names.ruleName } });
    } else {
      if (!(await getSource(names.valueName))?.trim()) {
        throw new Error('Save the script source before adding bindings');
      }
      await request('rules/add', { body: { name: names.ruleName, value } });
    }
    const updated = await getRule(names.ruleName);
    if ((updated?.value ?? null) !== value) {
      throw new Error('Whistle did not save the script bindings');
    }
    return { ...names, bindings: readBindings(updated, names), selected: Boolean(updated?.selected) };
  });

  register('whistle_script_enable', 'Enable or disable the named script rule. Enabling honors Whistle single-selection mode.', {
    name: scriptName,
    enabled: z.boolean()
  }, async ({ name, enabled }) => {
    const names = scriptNames(name);
    const rule = await getRule(names.ruleName);
    const bindings = readBindings(rule, names);
    if (enabled) {
      if (!bindings.length || !(await getSource(names.valueName))?.trim()) {
        throw new Error('Save the script source and bindings before enabling the script rule');
      }
      const status = await request('rules/status');
      if (status.disabled) {
        throw new Error('Whistle rules are globally disabled');
      }
      if (!status.multiSelect && status.list.some(item => item.selected && item.name !== 'Default' && item.name !== names.ruleName)) {
        throw new Error('Whistle is in single-selection mode with another rule selected. Use multiple selection or disable the other rule first.');
      }
    }
    if (Boolean(rule?.selected) !== enabled) {
      await request(enabled ? 'rules/select2' : 'rules/unselect2', { body: { name: names.ruleName } });
      if (Boolean((await getRule(names.ruleName))?.selected) !== enabled) {
        throw new Error('Whistle did not change the script rule selection');
      }
    }
    return { ...names, selected: enabled };
  });

  register('whistle_script_remove', 'Remove an unreferenced script from Whistle Values. Remove its bindings and any references in other stored rules first.', {
    name: scriptName
  }, async ({ name }) => {
    const names = scriptNames(name);
    const previous = await getSource(names.valueName);
    if (typeof previous !== 'string') {
      return { ...names, removed: false };
    }
    const usedBy = references(await request('rules/list'), names.valueName, false);
    if (usedBy.length) {
      throw new Error(`Remove references from these rules before deleting the script: ${usedBy.join(', ')}`);
    }
    await request('values/remove', { body: { name: names.valueName } });
    if (typeof await getSource(names.valueName) === 'string') {
      throw new Error('Whistle did not remove the script source');
    }
    return { ...names, removed: true };
  }, { destructiveHint: true });
};
