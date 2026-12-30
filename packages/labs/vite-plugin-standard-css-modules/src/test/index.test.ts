import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import type { ImportDeclaration } from '@oxc-project/types';
import { build, type Rollup } from 'vite';
import { fileURLToPath } from 'url';
import path from 'path';

import {
	buildVirtualModuleCode,
	findCssImports,
	getCssAttributeType,
	resolveParser,
	standardCssModules,
	type Options,
} from '../index.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Resolve back to src/test/fixtures regardless of whether we run from src/ or dist/
const FIXTURES = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	'../../src/test/fixtures',
);

const parseSync = await resolveParser();

/** Parse source and return ImportDeclaration nodes. */
function parseImports(code: string) {
	const { program } = parseSync('test.ts', code);
	return program.body.filter(
		(n): n is ImportDeclaration => n.type === 'ImportDeclaration',
	);
}

/**
 * Run vite.build on a fixture entry file and return the generated code.
 * This exercises the full plugin pipeline (resolve → transform).
 */
async function buildFixture(
	entryFile: string,
	options?: { ssr?: boolean; pluginOptions?: Options },
): Promise<string> {
	const entry = path.resolve(FIXTURES, entryFile);

	const result = await build({
		root: FIXTURES,
		logLevel: 'silent',
		plugins: [standardCssModules(options?.pluginOptions)],
		build: {
			write: false,
			...(options?.ssr
				? { ssr: entry, rollupOptions: { input: entry } }
				: { lib: { entry, formats: ['es'] } }),
		},
	});

	const output = Array.isArray(result) ? result[0] : result;
	const chunk =
		'output' in output! ? (output as Rollup.RollupOutput).output[0] : undefined;
	return chunk?.type === 'chunk' ? chunk.code : '';
}

// -----------------------------------------------------------------------------
// Unit tests — pure helpers
// -----------------------------------------------------------------------------

describe('getCssAttributeType', () => {
	it('returns "css" for type: "css"', () => {
		const [node] = parseImports(
			`import s from './a.css' with { type: 'css' };`,
		);
		assert.equal(getCssAttributeType(node!.attributes), 'css');
	});

	it('returns "css-lit" for type: "css-lit"', () => {
		const [node] = parseImports(
			`import s from './a.css' with { type: 'css-lit' };`,
		);
		assert.equal(getCssAttributeType(node!.attributes), 'css-lit');
	});

	it('returns null for type: "json"', () => {
		const [node] = parseImports(
			`import d from './data.json' with { type: 'json' };`,
		);
		assert.equal(getCssAttributeType(node!.attributes), null);
	});

	it('returns null when no attributes', () => {
		const [node] = parseImports(`import s from './a.css';`);
		assert.equal(getCssAttributeType(node!.attributes), null);
	});
});

describe('findCssImports', () => {
	it('finds a single CSS import', () => {
		const code = `import s from './a.css' with { type: 'css' };`;
		const imports = parseImports(code);
		const matches = findCssImports(imports);
		assert.equal(matches.length, 1);
		assert.equal(matches[0]!.type, 'css');
	});

	it('finds multiple CSS imports', () => {
		const code = [
			`import a from './a.css' with { type: 'css' };`,
			`import b from './b.scss' with { type: 'css-lit' };`,
		].join('\n');
		const matches = findCssImports(parseImports(code));
		assert.equal(matches.length, 2);
		assert.equal(matches[0]!.type, 'css');
		assert.equal(matches[1]!.type, 'css-lit');
	});

	it('ignores non-CSS imports with attributes', () => {
		const code = `import d from './data.json' with { type: 'json' };`;
		const matches = findCssImports(parseImports(code));
		assert.equal(matches.length, 0);
	});

	it('ignores CSS imports without with { type }', () => {
		const code = `import s from './a.css';`;
		const matches = findCssImports(parseImports(code));
		assert.equal(matches.length, 0);
	});

	it('recognises all CSS-like extensions', () => {
		const exts = [
			'css',
			'scss',
			'sass',
			'less',
			'styl',
			'stylus',
			'pcss',
			'sss',
		];
		const code = exts
			.map((e, i) => `import s${i} from './f.${e}' with { type: 'css' };`)
			.join('\n');
		const matches = findCssImports(parseImports(code));
		assert.equal(matches.length, exts.length);
	});
});

describe('buildVirtualModuleCode', () => {
	it('generates CSSStyleSheet code (sheet mode)', () => {
		const out = buildVirtualModuleCode('/abs/a.css', false);
		assert.ok(out.includes('new CSSStyleSheet()'));
		assert.ok(out.includes('replaceSync'));
		assert.ok(out.includes('from "/abs/a.css?inline"'));
		assert.ok(out.includes('export default __sheet'));
		assert.ok(!out.includes('unsafeCSS'));
	});

	it('generates unsafeCSS code (lit mode)', () => {
		const out = buildVirtualModuleCode('/abs/a.css', true);
		assert.ok(out.includes('unsafeCSS'));
		assert.ok(out.includes("from 'lit'"));
		assert.ok(out.includes('from "/abs/a.css?inline"'));
		assert.ok(out.includes('export default __styles'));
		assert.ok(!out.includes('CSSStyleSheet'));
	});

	it('uses stable identifiers (no per-import mangling)', () => {
		const out = buildVirtualModuleCode('/abs/x.css', true);
		assert.ok(out.includes('__raw'));
		assert.ok(out.includes('__styles'));
		// No localName-suffixed identifiers
		assert.ok(!out.includes('__raw_'));
	});
});

// -----------------------------------------------------------------------------
// Integration tests — full Vite pipeline
// -----------------------------------------------------------------------------

describe('standardCssModules plugin (vite.build)', () => {
	it('transforms type: "css" to CSSStyleSheet in client mode', async () => {
		const code = await buildFixture('entry-css.ts');
		assert.ok(code.includes('new CSSStyleSheet'));
		assert.ok(code.includes('replaceSync'));
		assert.ok(code.includes('color:red'));
	});

	it('transforms type: "css" to unsafeCSS in SSR mode', async () => {
		const code = await buildFixture('entry-css.ts', { ssr: true });
		assert.ok(code.includes('unsafeCSS'));
		assert.ok(!code.includes('CSSStyleSheet'));
		assert.ok(code.includes('color:red'));
	});

	it('transforms type: "css-lit" to unsafeCSS in client mode', async () => {
		const code = await buildFixture('entry-css-lit.ts');
		assert.ok(code.includes('unsafeCSS'));
		assert.ok(code.includes('color:red'));
		// Our plugin should NOT emit the CSSStyleSheet wrapper pattern
		assert.ok(!code.includes('__sheet_'));
	});

	it('leaves files without CSS import attributes untouched', async () => {
		const code = await buildFixture('entry-no-css.ts');
		assert.ok(!code.includes('CSSStyleSheet'));
		assert.ok(!code.includes('unsafeCSS'));
		assert.ok(code.includes('hello world'));
	});

	it('handles multiple CSS imports in one file', async () => {
		const code = await buildFixture('entry-multi.ts');
		assert.ok(code.includes('CSSStyleSheet'));
		assert.ok(code.includes('unsafeCSS'));
	});
});

// -----------------------------------------------------------------------------
// Integration tests — outputMode option
// -----------------------------------------------------------------------------

describe('outputMode option', () => {
	it('forces CSSResult on client when outputMode is "CSSResult"', async () => {
		const code = await buildFixture('entry-css.ts', {
			pluginOptions: { outputMode: 'CSSResult' },
		});
		assert.ok(code.includes('unsafeCSS'));
		assert.ok(!code.includes('__sheet_'));
		assert.ok(code.includes('color:red'));
	});

	it('forces CSSStyleSheet in SSR when outputMode is "CSSStyleSheet"', async () => {
		const code = await buildFixture('entry-css.ts', {
			ssr: true,
			pluginOptions: { outputMode: 'CSSStyleSheet' },
		});
		assert.ok(code.includes('new CSSStyleSheet'));
		assert.ok(code.includes('replaceSync'));
		assert.ok(!code.includes('unsafeCSS'));
	});

	it('forces CSSStyleSheet even for css-lit imports', async () => {
		const code = await buildFixture('entry-css-lit.ts', {
			pluginOptions: { outputMode: 'CSSStyleSheet' },
		});
		assert.ok(code.includes('new CSSStyleSheet'));
		assert.ok(code.includes('replaceSync'));
		assert.ok(!code.includes('unsafeCSS'));
	});

	it('forces CSSResult for all imports in multi-import file', async () => {
		const code = await buildFixture('entry-multi.ts', {
			pluginOptions: { outputMode: 'CSSResult' },
		});
		assert.ok(code.includes('unsafeCSS'));
		assert.ok(!code.includes('__sheet_'));
	});
});

// -----------------------------------------------------------------------------
// Integration tests — vendor / external dependency handling
// -----------------------------------------------------------------------------

describe('vendor dependency with CSS import attributes', () => {
	it('transforms CSS import attributes in vendor libs (default options)', async () => {
		const code = await buildFixture('entry-vendor.ts');
		assert.ok(
			code.includes('CSSStyleSheet') || code.includes('replaceSync'),
			'vendor CSS import should be transformed to CSSStyleSheet',
		);
		assert.ok(
			code.includes('color:green') || code.includes('color: green'),
			'vendor CSS content should be inlined',
		);
	});

	it('transforms vendor deps even when excluded by filter (simulating node_modules)', async () => {
		// This simulates the real scenario: a pre-built vendor lib lives in
		// node_modules and is excluded by the default `exclude` pattern.
		// The plugin MUST still transform CSS import attributes in those files
		// because no bundler handles them natively.
		const code = await buildFixture('entry-vendor.ts', {
			pluginOptions: { exclude: ['**/vendor-lib/**'] },
		});
		assert.ok(
			code.includes('CSSStyleSheet') || code.includes('replaceSync'),
			'vendor CSS import should be transformed even when the file is in an excluded directory',
		);
		assert.ok(
			code.includes('color:green') || code.includes('color: green'),
			'vendor CSS content should be inlined',
		);
	});

	it('transforms vendor CSS import attributes in SSR mode', async () => {
		const code = await buildFixture('entry-vendor.ts', { ssr: true });
		assert.ok(
			code.includes('unsafeCSS'),
			'vendor CSS import should use unsafeCSS in SSR',
		);
		assert.ok(
			code.includes('color:green') || code.includes('color: green'),
			'vendor CSS content should be inlined in SSR',
		);
	});
});

// -----------------------------------------------------------------------------
// Self-contained virtual ids (gracile-web/gracile#16)
// -----------------------------------------------------------------------------

describe('virtual CSS module ids survive a cold plugin instance (#16)', () => {
	const cssPath = path.resolve(FIXTURES, 'basic.css');

	function freshPlugin() {
		const plugin = standardCssModules({ outputMode: 'CSSResult' }) as {
			resolveId: (id: string) => string | undefined;
			load: (id: string, opts?: { ssr?: boolean }) => string | undefined;
			transform: (code: string, id: string) => Promise<{ code: string } | null>;
			configResolved: (config: { root: string; command: string }) => void;
		};
		plugin.configResolved({ root: FIXTURES, command: 'build' });
		// The hooks use `this.resolve`; provide Vite's resolver shape.
		const ctx = {
			resolve: async (source: string) => ({
				id: path.resolve(FIXTURES, source.replace(/^\.\//, '')),
			}),
		};
		return { plugin, ctx };
	}

	it('round-trips mode and path through the id', async () => {
		const { virtualCssId, parseVirtualCssId } =
			(await import('../index.js')) as unknown as {
				virtualCssId: (mode: 'sheet' | 'lit', p: string) => string;
				parseVirtualCssId: (
					id: string,
				) => { cssAbsPath: string; useLit: boolean } | undefined;
			};
		const weird = '/tmp/a b/ünï/style.module.scss';
		assert.deepEqual(parseVirtualCssId(virtualCssId('lit', weird)), {
			cssAbsPath: weird,
			useLit: true,
		});
		assert.deepEqual(parseVirtualCssId(virtualCssId('sheet', weird)), {
			cssAbsPath: weird,
			useLit: false,
		});
		assert.ok(!virtualCssId('lit', weird).includes('/'));
		assert.equal(parseVirtualCssId('0123456789abcdef'), undefined);
	});

	it('loads a virtual module in a new plugin instance where transform never ran', async () => {
		const importer = path.resolve(FIXTURES, 'src/cached-importer.ts');
		const first = freshPlugin();
		const transformed = await first.plugin.transform.call(
			first.ctx,
			"import styles from './basic.css' with { type: 'css' };\nexport default styles;\n",
			importer,
		);
		assert.ok(transformed, 'importer should be transformed');
		const match = /from "(virtual:csm\/[^"]+)"/.exec(transformed!.code);
		assert.ok(match, 'transform should point at a virtual:csm module');
		const resolved = first.plugin.resolveId(match![1]!);
		assert.ok(resolved);

		// A second instance stands for a later Vitest run that serves the
		// importer from its file system cache: transform is not called.
		const second = freshPlugin();
		const loaded = second.plugin.load(resolved!);
		assert.equal(typeof loaded, 'string');
		assert.ok(loaded!.includes('basic.css?inline'), loaded);
		assert.ok(loaded!.includes('unsafeCSS'), loaded);
	});
});
