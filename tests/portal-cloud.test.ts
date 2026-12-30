import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCloudPortalSession, portalCloudError } from '../app/src/portal.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sql = fs.readFileSync(path.join(root, 'db', 'migrations', 'postgres', '0007_people_portals.sql'), 'utf8');

test('people portal tables exist and enable row-level security', () => {
  assert.match(sql, /create table if not exists public\.people_portals/i);
  assert.match(sql, /create table if not exists public\.people_portal_feedback/i);
  assert.match(sql, /alter table public\.people_portals enable row level security/i);
  assert.match(sql, /alter table public\.people_portal_feedback enable row level security/i);
});

test('people portal tables are owner-scoped and closed to anonymous table access', () => {
  assert.match(sql, /revoke all on public\.people_portals from public, anon/i);
  assert.match(sql, /revoke all on public\.people_portal_feedback from public, anon/i);
  for (const policy of [
    'people portals read own',
    'people portals insert own',
    'people portals update own',
    'people portals delete own',
    'people portal feedback read own',
    'people portal feedback update own',
    'people portal feedback delete own',
  ]) {
    assert.match(sql, new RegExp(`create policy "${policy}"[\\s\\S]*?auth\\.uid\\(\\)`, 'i'), `${policy} must use auth.uid()`);
    assert.match(sql, new RegExp(`create policy "${policy}"[\\s\\S]*?to authenticated`, 'i'), `${policy} is for authenticated owners only`);
  }
  assert.doesNotMatch(sql, /create policy[^;]*to anon/i, 'anonymous users never read the tables directly');
  assert.doesNotMatch(sql, /service_role/i, 'service-role credentials must never appear in the schema');
});

test('anonymous sign-in functions return only the matched statement and never store the password', () => {
  assert.match(sql, /create or replace function public\.financehub_portal_challenge\(p_username text\)/i);
  assert.match(sql, /create or replace function public\.financehub_portal_signin\(p_username text, p_hash text\)/i);
  assert.match(sql, /grant execute on function public\.financehub_portal_challenge\(text\) to anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.financehub_portal_signin\(text, text\) to anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.financehub_portal_feedback\(text, text, text\) to anon, authenticated/i);
  assert.match(sql, /revoke all on function public\.financehub_portal_publish\(jsonb\) from public, anon/i);
  assert.match(sql, /revoke all on function public\.financehub_portal_update_statement\(text, jsonb\) from public, anon/i);
  assert.match(sql, /extensions\.digest\(v_hash, 'sha256'\)/i, 'the publish function stores only a digest of the proof');
  assert.match(sql, /v_row\.verifier <> encode\(extensions\.digest\(p_hash, 'sha256'\), 'hex'\)/i, 'sign-in compares the digest');
  assert.doesNotMatch(sql, /\bpassword\b\s+text/i, 'no plaintext password column');
});

test('cloud portal errors translate setup and username failures into readable messages', () => {
  assert.match(portalCloudError({ message: 'Could not find the function public.financehub_portal_signin in the schema cache' }), /0007_people_portals\.sql/);
  assert.match(portalCloudError(new Error('That username is already used by another people sign-in.')), /different username/i);
  assert.match(portalCloudError(new Error('Failed to fetch')), /connection/i);
  assert.equal(portalCloudError(new Error('Something else')), 'Something else');
});

test('a cloud portal session is distinguished from a local portal', () => {
  const statement = {
    person: 'Alex', fullName: 'Alex Morgan', year: 2026, asOfDate: '2026-11-07',
    openingPence: 0, totalRepaidPence: 0, totalLentPence: 0, closingPence: 0, lines: [], updatedAt: 'now',
  };
  assert.equal(isCloudPortalSession({
    cloud: true, id: 'portal_1', person: 'Alex', username: 'alex', usernameKey: 'alex', hash: 'proof', statement,
  }), true);
  assert.equal(isCloudPortalSession({
    version: 1, id: 'portal_1', ownerId: 'owner', person: 'Alex', username: 'alex', usernameKey: 'alex',
    salt: 's', iterations: 600000, hash: 'h', statement, createdAt: 'now', updatedAt: 'now',
  }), false);
});
