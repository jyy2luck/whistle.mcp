#!/usr/bin/env node

const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const api = require('whistle/bin/api');
const { getConfig } = require('whistle/bin/use');
const { joinIpPort } = require('whistle/lib/util/common');
const { createBackend, createServer, instanceOptions } = require('./server');

function readConfig(client) {
  return new Promise((resolve, reject) => {
    getConfig({ client }, (error, config) => error ? reject(error) : resolve(config.options));
  });
}

async function discoverInstance() {
  const options = await readConfig(false).catch(() => readConfig(true));
  return instanceOptions('http://' + joinIpPort(options.host, options.port), options);
}

async function main() {
  const baseUrl = process.env.WHISTLE_MCP_WHISTLE_URL;
  const backend = createBackend(api, baseUrl ? instanceOptions(baseUrl) : discoverInstance);
  await createServer(backend).connect(new StdioServerTransport());
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
