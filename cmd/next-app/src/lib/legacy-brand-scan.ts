// Test-only: imports the TypeScript compiler. Never import this from app code.
import ts from 'typescript';

export interface LegacyBrandHit {
  line: number;
  text: string;
}

const LEGACY_NAME = /(?<![\w.:/-])(pwusage|powerwall usage)(?![\w/:-]|\.\w)/i;

/**
 * Finds user-facing legacy names ("pwusage", "Powerwall Usage") in string
 * literals, template parts and JSX text. Comments are never scanned, and
 * identifiers that are kept on purpose (URLs, schemes, env vars, keys) are
 * excluded by the pattern.
 */
export function findLegacyBrandStrings(source: string, fileName: string): LegacyBrandHit[] {
  const kind = /\.[cm]?[jt]sx$/.test(fileName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const hits: LegacyBrandHit[] = [];

  const check = (node: ts.Node, text: string) => {
    if (!LEGACY_NAME.test(text)) return;
    const pos = node.getStart(file);
    hits.push({ line: file.getLineAndCharacterOfPosition(pos).line + 1, text });
  };

  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      check(node, node.text);
    } else if (ts.isJsxText(node)) {
      check(node, node.text.trim());
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return hits;
}
