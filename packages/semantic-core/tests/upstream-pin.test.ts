import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const contractsDir = fileURLToPath(new URL('../contracts/', import.meta.url));

interface UpstreamPin {
  version: string;
  repository: string;
  commit: string;
  files: Record<string, string>;
}

function gitBlobSha(bytes: Buffer): string {
  return createHash('sha1')
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex');
}

/**
 * Gate 1 requires the vendored semantic contracts to be byte-for-byte identical to the pinned
 * upstream commit. `upstream.json` records git blob SHAs, so this test recomputes them from the
 * bytes on disk: an accidental local edit fails here instead of silently forking the ontology.
 */
describe('reveta.semantic contract pin', () => {
  const pin = JSON.parse(
    readFileSync(`${contractsDir}upstream.json`, 'utf8'),
  ) as UpstreamPin;

  it('declares a commit and a full file manifest', () => {
    expect(pin.version).toBe('reveta.semantic/0.1.0');
    expect(pin.commit).toMatch(/^[a-f0-9]{40}$/);
    expect(Object.keys(pin.files).sort()).toEqual([
      'fixture.json',
      'registry.json',
      'snapshot.schema.json',
    ]);
  });

  it('matches every declared git blob SHA byte for byte', () => {
    for (const [file, expected] of Object.entries(pin.files)) {
      const bytes = readFileSync(`${contractsDir}${file}`);
      expect(gitBlobSha(bytes), `${file} drifted from ${pin.repository}@${pin.commit}`).toBe(
        expected,
      );
    }
  });

  it('ships no extra contract files beyond the pin', () => {
    const onDisk = readdirSync(contractsDir)
      .filter((name) => name.endsWith('.json') && name !== 'upstream.json')
      .sort();
    expect(onDisk).toEqual(Object.keys(pin.files).sort());
  });

  // Both runtimes consume the snapshot by version, not by file position: the vendored registry, the
  // fixture a consumer replays, and the pin that names the upstream commit must all agree, or Aura
  // would accept a snapshot DataFoundry never served under that contract version.
  it('keeps the registry, fixture and pin on one snapshot version', () => {
    const registry = JSON.parse(readFileSync(`${contractsDir}registry.json`, 'utf8')) as {
      version: string;
    };
    const fixture = JSON.parse(readFileSync(`${contractsDir}fixture.json`, 'utf8')) as {
      version: string;
    };
    expect(registry.version).toBe(pin.version);
    expect(fixture.version).toBe(pin.version);
  });
});
