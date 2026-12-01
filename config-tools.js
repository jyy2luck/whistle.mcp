const { z } = require('zod');

const name = z.string().min(1).max(254).refine((value) =>
  value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value) &&
  !Object.prototype.hasOwnProperty.call(Object.prototype, value), 'Invalid Whistle name');
const newName = name.refine((value) =>
  !/[\\/]/.test(value) && Buffer.byteLength(value) <= 230, 'Invalid storage filename');
const valueName = newName.refine((value) => !/[\s#]/.test(value),
  'A Values name cannot contain whitespace or #');
const groupFlag = z.boolean().optional();
const contents = z.string().max(1024 * 1024);
const readOnly = { readOnlyHint: true };
const destructive = { destructiveHint: true };
const idempotent = { idempotentHint: true };

function storageName(label, group) {
  return group ? '\r' + label : label;
}

function describeItems(files) {
  let groupName = null;
  return files.map((file) => {
    const isGroup = file.name.startsWith('\r');
    const item = { name: isGroup ? file.name.slice(1) : file.name, isGroup };
    if (isGroup) {
      groupName = item.name;
    } else {
      item.groupName = groupName;
      if (typeof file.selected === 'boolean') {
        item.selected = file.selected;
      }
      item.value = file.data ?? '';
    }
    return item;
  });
}

function findItem(list, label, group) {
  return list.find((item) => item.name === label && item.isGroup === Boolean(group));
}

function requireItem(list, label, group) {
  const item = findItem(list, label, group);
  if (!item) {
    throw new Error(`${group ? 'Group' : 'Entry'} not found: ${label}`);
  }
  return item;
}

module.exports = function registerConfigTools(register, request, api) {
  const reparseRules = (defaultRule) => {
    // Reapply Default so Whistle refreshes the rules without changing named selections.
    return request(defaultRule.selected ? 'rules/select2' : 'rules/unselect2', { body: { name: 'Default' } });
  };

  for (const kind of ['rule', 'value']) {
    const isRule = kind === 'rule';
    const collection = kind + 's';
    const singularTool = 'whistle_' + kind;
    const pluralTool = 'whistle_' + collection;
    const entryName = isRule ? newName : valueName;
    const upsertShape = { name: entryName, value: contents, groupName: name.optional() };

    const getList = async () => {
      if (api) {
        const files = (await api[collection].getList()).map((file) => ({ ...file, data: file.value }));
        if (isRule) {
          const defaults = await api.rules.get('Default');
          files.unshift({ name: 'Default', selected: defaults.selected, data: defaults.value });
        }
        return describeItems(files);
      }
      const result = await request(`${collection}/list`);
      const files = isRule ? [{ name: 'Default', data: result.defaultRules, selected: !result.defaultRulesIsDisabled },
        ...result.list] : result.list;
      return describeItems(files);
    };

    const upsert = async ({ name: label, value, groupName }, overwrite = true) => {
      const list = await getList();
      const previous = findItem(list, label);
      if (!overwrite && previous && (label !== 'Default' || !isRule || previous.value)) {
        return { name: label, skipped: true };
      }
      if (groupName) {
        if (label === 'Default' && isRule) {
          throw new Error('Default always stays at the top level');
        }
        requireItem(list, groupName, true);
      }
      const body = { name: label, value };
      if (groupName) {
        body.groupName = storageName(groupName, true);
      }
      await request(`${collection}/add`, { body });
      const updated = await getList();
      const current = requireItem(updated, label);
      if (current.value !== value || (groupName && current.groupName !== groupName)) {
        throw new Error(`Could not verify the saved ${kind}: ${label}`);
      }
      if (isRule && current.selected && label !== 'Default') {
        await reparseRules(updated[0]);
      }
      return current;
    };

    register(pluralTool + '_list', `List Whistle ${collection} and groups in display order.`, {
      includeContents: z.boolean().optional()
    }, async ({ includeContents }) => {
      const items = await getList();
      if (!includeContents) {
        for (const item of items) {
          delete item.value;
        }
      }
      return { items };
    }, readOnly);

    register(singularTool + '_get', `Read one Whistle ${kind} by name.`, { name }, async ({ name: label }) => {
      const query = isRule ? { name: label } : { key: label };
      const { value } = await request(`${collection}/value`, { query });
      if (value == null) {
        throw new Error(`${kind} not found: ${label}`);
      }
      return isRule ? { name: label, ...value, value: value.value ?? '' } : { name: label, value };
    }, readOnly);

    register(singularTool + '_upsert', `Create or replace a Whistle ${kind}. Supply groupName to place it in an existing group.`,
      upsertShape, (args) => upsert(args), { ...destructive, ...idempotent });

    register(singularTool + '_group_create', `Create a Whistle ${kind} group.`, { name: entryName },
      async ({ name: label }) => {
        await request(`${collection}/add`, { body: { name: storageName(label, true), value: '' } });
        return requireItem(await getList(), label, true);
      }, idempotent);

    register(singularTool + '_rename', `Rename a Whistle ${kind} or, with group=true, a group.`, {
      name, newName: entryName, group: groupFlag
    }, async ({ name: label, newName: destination, group }) => {
      const list = await getList();
      const original = requireItem(list, label, group);
      if (label === destination) {
        return original;
      }
      if (isRule && !group && label === 'Default') {
        throw new Error('The Default rule cannot be renamed');
      }
      if (findItem(list, destination, group)) {
        throw new Error(`The name is already in use: ${destination}`);
      }
      await request(`${collection}/rename`, {
        body: { name: storageName(label, group), newName: storageName(destination, group) }
      });
      const updated = await getList();
      if (findItem(updated, label, group)) {
        throw new Error(`Could not rename ${label}`);
      }
      const renamed = requireItem(updated, destination, group);
      if (isRule && renamed.selected) {
        await reparseRules(updated[0]);
      }
      return renamed;
    }, destructive);

    register(singularTool + '_remove', `Remove a Whistle ${kind}. Set group=true to remove only the group heading and keep its entries.`, {
      name, group: groupFlag
    }, async ({ name: label, group }) => {
      if (isRule && !group && label === 'Default') {
        throw new Error('Clear or disable the Default rule instead');
      }
      await request(`${collection}/remove`, { body: { name: storageName(label, group) } });
      if (findItem(await getList(), label, group)) {
        throw new Error(`Could not remove ${label}`);
      }
      return { name: label, removed: true };
    }, { ...destructive, ...idempotent });

    register(singularTool + '_move', `Move a Whistle ${kind} relative to another entry in display order. With group=true, move the group and all its entries relative to another group.${isRule ? ' Set toTop=true to put a named rule first.' : ''}`, {
      name, target: isRule ? name.optional() : name, group: groupFlag, targetGroup: groupFlag,
      ...(isRule ? { toTop: z.boolean().optional() } : {})
    }, async ({ name: label, target, group, targetGroup, toTop }) => {
      const list = await getList();
      const item = requireItem(list, label, group);
      if (toTop) {
        if (group || label === 'Default' || target || targetGroup) {
          throw new Error('Provide only a named rule and toTop=true');
        }
        if (api) {
          if (!await api.rules.moveToTop(label)) {
            throw new Error(`Could not move ${label} to the top`);
          }
        } else {
          await request('rules/move-top', { body: { name: label } });
        }
        const updated = await getList();
        if (updated[1]?.name !== label || updated[1].isGroup) {
          throw new Error(`Could not verify the new position of ${label}`);
        }
        return updated[1];
      }
      if (!target) {
        throw new Error('Provide the name of the target entry');
      }
      requireItem(list, target, targetGroup);
      if ((isRule && ((!group && label === 'Default') || (!targetGroup && target === 'Default'))) ||
          (group && !targetGroup)) {
        throw new Error('Move groups relative to other groups and keep Default at the top');
      }
      const from = storageName(label, group);
      const to = storageName(target, targetGroup);
      if (from !== to) {
        await request(`${collection}/move-to`, { body: { from, to, group: String(Boolean(group)) } });
        if (isRule && group) {
          await reparseRules((await getList())[0]);
        }
      }
      return requireItem(await getList(), item.name, item.isGroup);
    }, destructive);

    register(pluralTool + '_import', `Import up to 50 Whistle ${collection}. Existing entries are kept unless overwrite=true. Returns the outcome for each entry.`, {
      items: z.array(z.object(upsertShape)).min(1).max(50), overwrite: z.boolean().optional()
    }, async ({ items, overwrite = false }) => {
      const results = [];
      for (const item of items) {
        try {
          const result = await upsert(item, overwrite);
          results.push({ name: item.name, status: result.skipped ? 'skipped' : 'saved' });
        } catch (error) {
          results.push({ name: item.name, status: 'error', message: error instanceof Error ? error.message : String(error) });
        }
      }
      return { results };
    }, destructive);
  }

  register('whistle_rule_set_enabled', 'Enable or disable a rule, including Default. Enabling a named rule in single-select mode can deselect other named rules.', {
    name, enabled: z.boolean()
  }, async ({ name: label, enabled }) => {
    await request(enabled ? 'rules/select2' : 'rules/unselect2', { body: { name: label } });
    const { list, multiSelect, disabled } = await request('rules/status');
    if (list.find((item) => item.name === label)?.selected !== enabled) {
      throw new Error(`Could not update the selection of ${label}`);
    }
    return { name: label, enabled, multiSelect, disabled, selected: list.filter((item) => item.selected).map((item) => item.name) };
  }, { ...destructive, ...idempotent });

  register('whistle_rules_set_options', 'Read or set Whistle rules selection mode, priority order, and global enablement.', {
    multiSelect: z.boolean().optional(), laterRulesFirst: z.boolean().optional(), disabled: z.boolean().optional()
  }, async ({ multiSelect, laterRulesFirst, disabled }) => {
    const updates = [
      { value: multiSelect, key: 'multiSelect', path: 'allow-multiple-choice', field: 'allowMultipleChoice' },
      { value: laterRulesFirst, key: 'laterRulesFirst', path: 'enable-back-rules-first', field: 'backRulesFirst' },
      { value: disabled, key: 'disabled', path: 'disable-all-rules', field: 'disabledAllRules' }
    ];
    for (const update of updates) {
      if (update.value === undefined) {
        continue;
      }
      if (api && update.key === 'disabled') {
        await (update.value ? api.rules.turnOff() : api.rules.turnOn());
      } else {
        await request('rules/' + update.path, { body: { [update.field]: update.value ? '1' : '0' } });
      }
    }
    const [status, multiSelectPreference] = await Promise.all([
      request('rules/status'), api ? api.rules.isMultiSelect() : request('rules/is-multi-select').then((result) => result.multiSelect)
    ]);
    for (const { key, value } of updates) {
      if (value !== undefined && Boolean(status[key]) !== value) {
        throw new Error(`Could not set ${key}`);
      }
    }
    return { multiSelect: Boolean(status.multiSelect), multiSelectPreference, laterRulesFirst: Boolean(status.laterRulesFirst), disabled: Boolean(status.disabled) };
  }, { ...destructive, ...idempotent });
};
