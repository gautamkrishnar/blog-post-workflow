import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_TEST_ENV } from './testUtils/default-env.js';

describe('dirty README before pull', () => {
	for (const staged of [false, true]) {
		it(`warns before rebase rejects ${staged ? 'staged' : 'unstaged'} edits`, () => {
			const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-pull-'));
			const env = {
				...DEFAULT_TEST_ENV,
				PATH: process.env.PATH,
				SystemRoot: process.env.SystemRoot,
				HOME: cwd,
				LC_ALL: 'C',
				GIT_CONFIG_NOSYSTEM: '1',
				GIT_ALLOW_PROTOCOL: 'file',
				INPUT_README_PATH: 'README.md',
			};
			const git = (...args) => {
				const res = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
				assert.equal(res.status, 0, res.stderr);
			};
			try {
				const file = path.join(cwd, 'README.md');
				fs.writeFileSync(file, 'heading\n');
				git('init', '-b', 'main');
				git('add', 'README.md');
				git(
					'-c',
					'user.name=Test',
					'-c',
					'user.email=test@example.org',
					'commit',
					'-m',
					'fixture',
				);
				git('config', 'branch.main.remote', '.');
				git('config', 'branch.main.merge', 'refs/heads/main');
				fs.appendFileSync(file, 'local edit\n');
				if (staged) git('add', 'README.md');

				// Exercise real Git sync with commit/push still disabled by TEST_MODE.
				const workflow = new URL(
					'../src/blog-post-workflow.js',
					import.meta.url,
				);
				const result = spawnSync(
					process.execPath,
					[
						'--input-type=module',
						'-e',
						'const {runWorkflow}=await import(process.argv[1]); await runWorkflow({pull:true})',
						workflow.href,
					],
					{ cwd, env, encoding: 'utf8' },
				);
				assert.equal(result.status, 1, result.stderr);
				assert.match(result.stdout, /::warning file=README.md,line=2::/);
				assert.match(result.stdout, /cannot pull|cannot rebase/i);
				assert.equal(fs.readFileSync(file, 'utf8'), 'heading\nlocal edit\n');
			} finally {
				fs.rmSync(cwd, { recursive: true, force: true });
			}
		});
	}
});
