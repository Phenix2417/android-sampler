// After `eas init` links the EAS project, point expo.updates.url at it (CI only; not committed).
import { readFileSync, writeFileSync } from 'node:fs';

const app = JSON.parse(readFileSync('app.json', 'utf8'));
const id = app.expo?.extra?.eas?.projectId;
if (!id) throw new Error('No extra.eas.projectId in app.json — did `eas init` run?');
app.expo.updates = { ...(app.expo.updates ?? {}), url: `https://u.expo.dev/${id}` };
writeFileSync('app.json', JSON.stringify(app, null, 2) + '\n');
console.log(`updates.url = https://u.expo.dev/${id}`);
