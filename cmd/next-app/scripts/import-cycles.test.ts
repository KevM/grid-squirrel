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

// Store one concrete import per edge so a feature cycle points to actionable files.
type Graph = Map<string, Map<string, string>>;

function addEdge(graph: Graph, from: string, to: string, example: string) {
    const edges = graph.get(from) ?? new Map<string, string>();
    if (!edges.has(to)) edges.set(to, example);
    graph.set(from, edges);
}

function dependencyGraphs(files: Set<string>, read: (file: string) => string) {
    const modules: Graph = new Map();
    const features: Graph = new Map();
    const owner = (path: string) => /^src\/features\/([^/]+)\//.exec(path)?.[1];
    for (const file of files) {
        for (const specifier of staticImports(file, read(file))) {
            if (!specifier.startsWith('.') && !specifier.startsWith('@/')) continue;
            const base = specifier.startsWith('@/') ? posix.join('src', specifier.slice(2))
                : posix.join(posix.dirname(file), specifier);
            const stem = base.replace(/\.jsx?$/, '');
            const target = [base, stem + '.ts', stem + '.tsx', stem + '/index.ts', stem + '/index.tsx']
                .find(candidate => files.has(candidate));
            if (!target) continue;
            addEdge(modules, file, target, file);
            const from = owner(file);
            const to = owner(target);
            if (from && to && from !== to) addEdge(features, from, to, `${file} imports ${target}`);
        }
    }
    return { modules, features };
}

function findCycles(graph: Graph, showExamples = false): string[] {
    const visited = new Set<string>();
    const stack: string[] = [];
    const cycles: string[] = [];

    function visit(file: string) {
        const start = stack.indexOf(file);
        if (start !== -1) {
            const path = [...stack.slice(start), file];
            const examples = path.slice(1).map((to, i) => graph.get(path[i])!.get(to)!);
            cycles.push([path.join(' -> '), ...(showExamples ? examples : [])].join('\n'));
            return;
        }
        if (visited.has(file)) return;
        visited.add(file);
        stack.push(file);
        for (const target of graph.get(file)?.keys() ?? []) visit(target);
        stack.pop();
    }

    for (const file of graph.keys()) visit(file);
    return cycles;
}

it('reports a closed path through aliases, directory exports and side effects', () => {
    const sources = new Map([
        ['src/a.ts', "import View, { type Props } from '@/view';"],
        ['src/view/index.ts', "export { default } from './View.js';"],
        ['src/view/View.tsx', "import '../a';"],
    ]);
    expect(findCycles(dependencyGraphs(new Set(sources.keys()), file => sources.get(file)!).modules))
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

it('detects a three-feature cycle even when no file imports back', () => {
    const sources = new Map([
        ['src/features/a/view.ts', "import '@/features/b/data';"],
        ['src/features/b/data.ts', ''],
        ['src/features/b/view.ts', "export * from '../c/data';"],
        ['src/features/c/data.ts', ''],
        ['src/features/c/view.ts', "import '../a/data';"],
        ['src/features/a/data.ts', "import './other';"],
        ['src/features/a/other.ts', ''],
    ]);
    const { modules, features } = dependencyGraphs(new Set(sources.keys()), file => sources.get(file)!);
    expect(findCycles(modules)).toEqual([]);
    expect(findCycles(features, true)).toEqual([[
        'a -> b -> c -> a',
        'src/features/a/view.ts imports src/features/b/data.ts',
        'src/features/b/view.ts imports src/features/c/data.ts',
        'src/features/c/view.ts imports src/features/a/data.ts',
    ].join('\n')]);
});

it('keeps production web modules and features free of circular static imports', () => {
    const files = globSync('src/**/*.{ts,tsx}', {
        exclude: ['**/node_modules/**', '**/*.test.*', '**/*.spec.*', '**/*.d.ts', '**/__tests__/**', '**/test-support/**'],
    }).map(file => file.replaceAll(sep, '/')).sort();
    expect(files.length).toBeGreaterThan(0);
    const { modules, features } = dependencyGraphs(new Set(files), file => readFileSync(file, 'utf8'));
    expect(features.size).toBeGreaterThan(0);
    expect(findCycles(modules)).toEqual([]);
    expect(findCycles(features, true)).toEqual([]);
});
