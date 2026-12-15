import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Read-only build input. Original SaaS Knowledge remains the one source owner.
// Follow the existing Cloud package-spine provenance pattern without a Supabase
// client, a second writer, provider credentials or a new package dependency.
export const revision = '79e2f303e41662af2a8e7c3027ec4189127727d5';
export const source = Object.freeze({
  'knowledge-extraction.ts': 'b3697f874ab52b706a4e9b7331fff01358083deb8acab3376c32c80799bc6ab3',
  'knowledge-ingest-scope.ts': '277b63890e75cb898a61dd4407a21ebc2a2ce2c23388f6b0ced6cebf03144e31',
});
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export async function packageKnowledgePaste(sourceDirectory, target) {
  if (!sourceDirectory || !target) throw new Error('Verified source and empty package directory required');
  await mkdir(target, { recursive: true });
  if ((await readdir(target)).length) throw new Error('Knowledge package directory must be empty');
  const staged = [];
  for (const [name, expected] of Object.entries(source)) {
    const raw = await readFile(join(sourceDirectory, name));
    if (sha256(raw) !== expected) throw new Error(`Unreviewed Knowledge source ${name}`);
    const js = stripTypeScriptTypes(raw.toString('utf8'), { mode: 'transform' })
      .replace("from './knowledge-ingest-scope.ts'", "from './knowledge-ingest-scope.mjs'");
    staged.push([name.replace(/\.ts$/, '.mjs'), js]);
  }
  for (const name of ['knowledge-paste-carrier.mjs','knowledge-paste-history.mjs']) {
    staged.push([name, await readFile(new URL(`./${name}`, import.meta.url), 'utf8')]);
  }
  const output = Object.fromEntries(staged.map(([name, content]) => [name, sha256(content)]));
  for (const [name, content] of staged) await writeFile(join(target, name), content, { flag: 'wx' });
  await writeFile(join(target, 'source.json'), JSON.stringify({ revision, source, output })+'\n', { flag: 'wx' });
  return { revision, source, output };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await packageKnowledgePaste(process.argv[2], process.argv[3]);
}
