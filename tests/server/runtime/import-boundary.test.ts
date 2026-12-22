import { readFileSync, readdirSync } from 'node:fs';
import { posix, sep } from 'node:path';
import { buildSync } from 'esbuild';
import ts from 'typescript';
import { expect, it } from 'vitest';

// Remove an entry in the same change that removes its import. These are
// individual imports, so a second violation in an existing file still fails.
const serverExceptions = [
  'agent-runtime/conversation-title-task.ts -> next/server',
  'agent-runtime/route-response.ts -> next/server',
  'agents/http.ts -> next/server',
  'api-response.ts -> next/server',
  'classroom-storage.ts -> next/server',
  'folder-name-errors.ts -> next/server',
  'identity/anonymous-cookie.ts -> next/headers',
  'identity/resolve.ts -> next/headers',
  'materials/library-routes.ts -> next/server',
  'media-origin.ts -> next/server',
  'render-queue/routes.ts -> next/server',
  'resolve-model.ts -> next/server',
];

const clientPath = /^(?:components|lib\/(?:store|hooks))(?:\/|$)/;
const framework = /^(?:next|react|react-dom)(?:\/|$)/;

function serverImports(file: string, source: string) {
  // Include type imports, re-exports, literal import() and CommonJS require().
  const { importedFiles } = ts.preProcessFile(source, true, true);
  const imports: string[] = [];
  for (const { fileName } of importedFiles) {
    const target = fileName.startsWith('.')
      ? posix.join('lib/server', posix.dirname(file), fileName)
      : posix.normalize(fileName.replace(/^@\//, ''));
    if (framework.test(target) || clientPath.test(target)) imports.push(`${file} -> ${target}`);
  }
  return imports;
}

it('keeps framework and client imports out of lib/server', () => {
  const imports = readdirSync('lib/server', { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.[cm]?[jt]sx?$/.test(file))
    .flatMap((file) =>
      serverImports(file.split(sep).join('/'), readFileSync(`lib/server/${file}`, 'utf8')),
    );
  expect(imports.sort()).toEqual(serverExceptions);
});

it('checks relative paths and lazy imports without matching comments or sibling directories', () => {
  expect(
    serverImports(
      'runtime/example.ts',
      `
    // import 'react';
    import type { T } from 'next/server';
    export * from '../../store/stage';
    void import('@/components/widget');
    require('@/lib/hooks/use-stage');
    import '@/lib/storefront';
  `,
    ),
  ).toEqual([
    'runtime/example.ts -> next/server',
    'runtime/example.ts -> lib/store/stage',
    'runtime/example.ts -> components/widget',
    'runtime/example.ts -> lib/hooks/use-stage',
  ]);
});

// This second inventory follows value imports across mixed directories,
// including lazy branches. Keep it separate from the direct server rules.
const runtimeExceptions = [
  'lib/server/api-response.ts: next/server',
  'lib/server/identity/anonymous-cookie.ts: next/headers',
  'lib/server/identity/resolve.ts: next/headers',
];

function hasClientDirective(file: string) {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    ts.LanguageVariant.Standard,
    readFileSync(file, 'utf8'),
  );
  return scanner.scan() === ts.SyntaxKind.StringLiteral && scanner.getTokenValue() === 'use client';
}

it('prevents new browser modules on the standalone worker graph', () => {
  const { metafile } = buildSync({
    entryPoints: ['lib/server/runtime/main.ts'],
    bundle: true,
    platform: 'node',
    packages: 'external',
    format: 'esm',
    metafile: true,
    write: false,
  });
  const found: string[] = [];
  for (const [file, input] of Object.entries(metafile.inputs)) {
    const dependencies = input.imports
      .filter(
        ({ external, path }) =>
          external &&
          (framework.test(path) || /^(?:zustand|dexie|react-i18next)(?:\/|$)/.test(path)),
      )
      .map(({ path }) => path);
    if (clientPath.test(file) || hasClientDirective(file)) {
      dependencies.push('client');
    }
    if (dependencies.length) found.push(`${file}: ${dependencies.sort().join(', ')}`);
  }
  expect(found.sort()).toEqual(runtimeExceptions);
});
