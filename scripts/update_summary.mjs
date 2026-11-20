// Writes the Expo Go links for the update just published to the GitHub job summary.
import { appendFileSync, readFileSync } from 'node:fs';

const app = JSON.parse(readFileSync('app.json', 'utf8'));
const projectId = app.expo.extra.eas.projectId;
const updates = JSON.parse(readFileSync('update.json', 'utf8'));
const u = (Array.isArray(updates) ? updates : [updates]).find((x) => x.platform === 'android') ?? updates[0];
const runtime = u.runtimeVersion;
const latest = `exp://u.expo.dev/${projectId}?channel-name=main&runtime-version=${encodeURIComponent(runtime)}`;
const thisOne = `exp://u.expo.dev/${projectId}/group/${u.group}`;
const qr = (url) => `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(url)}`;
const md = `## Open in Expo Go

**Always the latest version (bookmark this):**
\`${latest}\`

![QR](${qr(latest)})

This update only: \`${thisOne}\`

Runtime: \`${runtime}\` · Expo Go must be signed in to the Expo account that owns the project.
Dashboard: https://expo.dev/projects/${projectId}/updates
`;
appendFileSync(process.env.GITHUB_STEP_SUMMARY ?? '/dev/stdout', md);
console.log(md);
