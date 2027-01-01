import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint();

async function violations(file: string, source: string) {
    const [result] = await eslint.lintText(source, { filePath: `src/features/example/${file}` });
    expect(result.fatalErrorCount).toBe(0);
    return result.messages.filter(message => message.ruleId === 'no-restricted-imports');
}

describe('feature dependencies', () => {
    it.each([
        ['server/load.ts', "import '@/app/site/page'"],
        ['server/load.ts', "import '../../../app/site/page'"],
        ['index.tsx', "export * from './server/load'"],
        ['components/Card.tsx', "import 'react-markdown'"],
        ['components/Card.tsx', "import '@/features/billing/server/load'"],
        ['components/Card.tsx', "import '../planning/timeline-inputs'"],
        ['domain/rule.ts', "import '../presentation/view'"],
        ['domain/rule.ts', "import 'node:fs'"],
        ['contracts/result.ts', "import '@/components/ui/Button'"],
        ['contracts/result.ts', "import '@/lib/db'"],
        ['presentation/label.ts', "import 'pg'"],
    ])('rejects %s with %s', async (file, source) => {
        expect(await violations(file, source)).toHaveLength(1);
    });

    it.each([
        ['components/Card.tsx', "import '../domain/rule'"],
        ['server/load.ts', "import 'node:fs'"],
        ['domain/rule.ts', "import '@/lib/db-types'"],
        ['domain/rule.test.ts', "import '../server/load'"],
    ])('allows %s with %s', async (file, source) => {
        expect(await violations(file, source)).toHaveLength(0);
    });
});
