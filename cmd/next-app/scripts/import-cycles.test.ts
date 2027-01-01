import { globSync, readFileSync } from 'node:fs';
import { posix, sep } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

// Static imports and re-exports only. Explicit type edges disappear at runtime,
// and a lazy import need not run during module initialization.
function staticImports(file: string, source: string): string[] {
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
    const imports: string[] = [];
    for (const node of ast.statements) {
        if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
        if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue;
        const clause = ts.isImportDeclaration(node) ? node.importClause : node;
        if (clause?.isTypeOnly) continue;
        const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
        const hasDefault = ts.isImportDeclaration(node) && node.importClause?.name;
        if (!hasDefault && bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))
            && bindings.elements.length && bindings.elements.every(element => element.isTypeOnly)) continue;
        imports.push(node.moduleSpecifier.text);
    }
    return imports;
}

function findCycles(files: Set<string>, read: (file: string) => string): string[] {
    const visited = new Set<string>();
    const stack: string[] = [];
    const cycles: string[] = [];

    function visit(file: string) {
        const start = stack.indexOf(file);
        if (start !== -1) {
            cycles.push([...stack.slice(start), file].join(' -> '));
            return;
        }
        if (visited.has(file)) return;
        visited.add(file);
        stack.push(file);
        for (const specifier of staticImports(file, read(file))) {
            if (!specifier.startsWith('.') && !specifier.startsWith('@/')) continue;
            const base = specifier.startsWith('@/') ? posix.join('src', specifier.slice(2))
                : posix.join(posix.dirname(file), specifier);
            const stem = base.replace(/\.jsx?$/, '');
            const target = [base, stem + '.ts', stem + '.tsx', stem + '/index.ts', stem + '/index.tsx']
                .find(candidate => files.has(candidate));
            if (target) visit(target);
        }
        stack.pop();
    }

    for (const file of files) visit(file);
    return cycles;
}

it('reports a closed path through aliases, directory exports and side effects', () => {
    const sources = new Map([
        ['src/a.ts', "import View, { type Props } from '@/view';"],
        ['src/view/index.ts', "export { default } from './View.js';"],
        ['src/view/View.tsx', "import '../a';"],
    ]);
    expect(findCycles(new Set(sources.keys()), file => sources.get(file)!))
        .toEqual(['src/a.ts -> src/view/index.ts -> src/view/View.tsx -> src/a.ts']);
});

it('excludes type-only imports, type re-exports and lazy imports', () => {
    expect(staticImports('example.ts', `
        import type { Model } from './model';
        import { type X } from './x';
        export type * from './types';
        export { type Y } from './y';
        const lazy = () => import('./later');
        export * from './values';
    `)).toEqual(['./values']);
});

it('keeps production web modules free of circular static imports', () => {
    const files = globSync('src/**/*.{ts,tsx}', {
        exclude: ['**/node_modules/**', '**/*.test.*', '**/*.spec.*', '**/*.d.ts', '**/__tests__/**', '**/test-support/**'],
    }).map(file => file.replaceAll(sep, '/')).sort();
    expect(files.length).toBeGreaterThan(0);
    expect(findCycles(new Set(files), file => readFileSync(file, 'utf8'))).toEqual([]);
});
