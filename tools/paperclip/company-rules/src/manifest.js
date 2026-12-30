export default {
  id: 'roots.company-rules',
  apiVersion: 1,
  version: '0.1.0',
  displayName: 'Company rules',
  description: 'Finished work wakes the supervisor, and questions for the owner send a phone alert.',
  author: 'Roots',
  categories: ['automation'],
  capabilities: [
    'events.subscribe', 'issues.read', 'agents.read', 'agents.invoke',
    'http.outbound', 'plugin.state.read', 'plugin.state.write',
  ],
  entrypoints: { worker: './src/worker.js' },
  instanceConfigSchema: {
    type: 'object',
    properties: { pushUrl: { type: 'string', description: 'Where phone alerts are sent. Leave empty for none.' } },
  },
};
