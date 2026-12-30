import { definePlugin, runWorker } from '@paperclipai/plugin-sdk';
import { followRules } from './rules.js';

const plugin = definePlugin({
  setup: async (ctx) => followRules(ctx),
  onHealth: async () => ({ status: 'ok' }),
});
export default plugin;
runWorker(plugin, import.meta.url);
