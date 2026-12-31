// Lists the websites named in requests the owner approved in Paperclip. It only reads; sites.ps1 asks the owner again
// before anything opens, because an agent on the same machine could write an approval into the database itself.
import { pathToFileURL } from 'node:url';

const FILES = /\.(md|m?js|jsx|json|py|ps1|sh|txt|html?|csv|pdf|sql|ya?ml|png|jpe?g|zip|css|toml|geojson|dxf)$/;
export function hostsIn(payload) {
  const words = [];
  const walk = (value) => { if (typeof value === 'string') words.push(value); else if (value && typeof value === 'object') Object.values(value).forEach(walk); };
  walk(payload);
  const found = words.join('\n').toLowerCase().replace(/(https?:\/\/[^\s/]+)\/\S*/g, '$1 ')
    .match(/(?<![\w@.-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?![\w-]|\.\w)/g) ?? [];
  return [...new Set(found)].filter((host) => !FILES.test(host));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { connect, redact } = await import('../company-review/collect.mjs');
  const sql = connect();
  try {
    const rows = await sql`select type, payload, decided_at from approvals where status = 'approved' and type <> 'hire_agent' order by decided_at`;
    const sites = new Map();
    for (const { payload, decided_at: at } of rows) for (const host of hostsIn(payload)) sites.set(host, { host, asked: redact(payload.title ?? 'a request without a title').slice(0, 150), at });
    console.log(JSON.stringify([...sites.values()]));
  } finally { await sql.end({ timeout: 2 }); }
}
