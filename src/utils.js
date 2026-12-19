import { spawn } from 'node:child_process';
import * as core from '@actions/core';
import { patchCoordinates } from '@mattbusel/throng-review/coordinates';

/**
 * Executes a command and returns its result as promise
 * @param cmd {string} command to execute
 * @param args {array} command line args
 * @param options {Object} extra options
 * @return {Promise<Object>}
 */
const exec = (cmd, args = [], options = {}) =>
	new Promise((resolve, reject) => {
		let outputData = '';
		let errorData = '';
		const optionsToCLI = {
			...options,
		};
		if (!optionsToCLI.stdio) {
			Object.assign(optionsToCLI, { stdio: ['inherit', 'inherit', 'inherit'] });
		}
		const app = spawn(cmd, args, optionsToCLI);
		if (app.stdout) {
			// Only needed for pipes
			app.stdout.on('data', (data) => {
				outputData += data.toString();
			});
		}
		if (app.stderr) {
			app.stderr.on('data', (data) => {
				errorData += data.toString();
			});
		}

		app.on('close', (code) => {
			if (code !== 0) {
				return reject({ code, outputData, errorData });
			}
			return resolve({ code, outputData, errorData });
		});
		app.on('error', () => reject({ code: 1, outputData, errorData }));
	});

/**
 * Builds the new readme by replacing the readme's <!-- BLOG-POST-LIST:START --><!-- BLOG-POST-LIST:END --> tags
 * @param previousContent {string} actual readme content
 * @param newContent {string} content to add
 * @return {string}: content after combining previousContent and newContent
 */
const buildReadme = (previousContent, newContent) => {
	const tagNameInput = core.getInput('comment_tag_name');
	const tagToLookFor = tagNameInput
		? `<!-- ${tagNameInput}:`
		: '<!-- BLOG-POST-LIST:';
	const closingTag = '-->';
	const tagNewlineFlag = core.getInput('tag_post_pre_newline') === 'true';
	const startOfOpeningTagIndex = previousContent.indexOf(
		`${tagToLookFor}START`,
	);
	const endOfOpeningTagIndex = previousContent.indexOf(
		closingTag,
		startOfOpeningTagIndex,
	);
	const startOfClosingTagIndex = previousContent.indexOf(
		`${tagToLookFor}END`,
		endOfOpeningTagIndex,
	);
	if (
		startOfOpeningTagIndex === -1 ||
		endOfOpeningTagIndex === -1 ||
		startOfClosingTagIndex === -1
	) {
		// Exit with error if comment is not found on the readme
		core.error(
			`Cannot find the comment tag on the readme:\n${tagToLookFor}START -->\n${tagToLookFor}END -->`,
		);
		process.exit(1);
	}
	return [
		previousContent.slice(0, endOfOpeningTagIndex + closingTag.length),
		tagNewlineFlag ? '\n' : '',
		newContent,
		tagNewlineFlag ? '\n' : '',
		previousContent.slice(startOfClosingTagIndex),
	].join('');
};

/**
 * Unicode aware javascript truncate
 * @param str {string} string to truncated
 * @param length {number} length to truncate
 * @return {string} truncated value
 */
const truncateString = (str, length) => {
	const trimmedString = str.trim();
	const truncatedString = [...trimmedString].slice(0, length).join('');
	return truncatedString === trimmedString
		? trimmedString
		: `${truncatedString.trim()}...`;
};

// The later git add stages the whole file, including edits from earlier steps.
// Inspect it before replacing the generated block. Never log the patch itself.
const warnAboutExistingEdits = async (
	file,
	execFn = exec,
	warn = core.warning,
) => {
	try {
		const { outputData } = await execFn(
			'git',
			[
				'diff',
				'--no-color',
				'--no-textconv',
				'--no-ext-diff',
				'--unified=0',
				'HEAD',
				'--',
				`:(literal)${file}`,
			],
			{ stdio: ['ignore', 'pipe', 'pipe'] },
		);
		let removed;
		for (const row of patchCoordinates(outputData)) {
			if (row.type === 'added') {
				warn(
					'This README already has edits that may be committed or overwritten by the feed update.',
					{ file, startLine: row.newLine },
				);
				return;
			}
			if (row.type === 'removed') removed ??= row.oldLine;
		}
		if (removed)
			warn(
				`This README already has a deletion at HEAD line ${removed} that may be committed with the feed update.`,
				{ file },
			);
	} catch {
		warn(
			'Unable to check this README for existing edits before the feed update.',
			{ file },
		);
	}
};

/**
 * Code to do git commit
 * @param githubToken {string} github token
 * @param readmeFilePaths {string[]} path to the readme file
 * @return {Promise<void>}
 */
const commitReadme = async (githubToken, readmeFilePaths, execFn = exec) => {
	// Getting config
	const committerUsername = core.getInput('committer_username');
	const committerEmail = core.getInput('committer_email');
	const commitMessage = core.getInput('commit_message');
	// Doing commit and push
	await execFn('git', ['config', '--global', 'user.email', committerEmail]);
	if (githubToken) {
		// git remote set-url origin
		await execFn('git', [
			'remote',
			'set-url',
			'origin',
			`https://${githubToken}@github.com/${process.env.GITHUB_REPOSITORY}.git`,
		]);
	}
	await execFn('git', ['config', '--global', 'user.name', committerUsername]);
	await execFn('git', ['add', ...readmeFilePaths]);
	await execFn('git', ['commit', '-m', commitMessage]);
	try {
		await execFn('git', ['push'], { stdio: ['pipe', 'pipe', 'pipe'] });
	} catch (err) {
		const errorOutput = err.errorData || '';
		if (
			errorOutput.includes('403') ||
			errorOutput.toLowerCase().includes('permission') ||
			errorOutput.toLowerCase().includes('denied')
		) {
			core.error(
				'Push failed due to insufficient permissions. Please add `contents: write` permission to your workflow file:\n\n' +
					'permissions:\n' +
					'  contents: write\n\n' +
					'See: https://github.com/gautamkrishnar/blog-post-workflow#readme',
			);
		}
		throw new Error(
			`git push failed with exit code ${err.code}: ${errorOutput}`,
		);
	}
	core.info('Readme updated successfully in the upstream repository');
};

/**
 * Compound parameter parser, Updates obj with compound parameters and returns item name
 * @param sourceWithParam filter source with compound param eg: stackoverflow/Comment by $author/
 * @param obj {Object} object to update
 * @return {string} actual source name eg: stackoverflow
 */
const updateAndParseCompoundParams = (sourceWithParam, obj) => {
	const param = sourceWithParam.split('/'); // Reading params ['stackoverflow','Comment by $author', '']
	if (param.length === 3) {
		Object.assign(obj, { [param[0]]: param[1] });
		return param[0]; // Returning source name
	}
	return sourceWithParam;
};

/**
 * Returns parsed parameterized templates as array or return null
 * @param template
 * @param keyName
 * @return {null|string[]}
 */
const getParameterisedTemplate = (template, keyName) => {
	const key = `$${keyName}(`;
	if (template.indexOf(key) > -1) {
		const startIndex = template.indexOf(key) + key.length;
		const endIndex = template.indexOf(')', startIndex);
		if (endIndex === -1) {
			return null;
		}
		return template
			.slice(startIndex, endIndex)
			.split(',')
			.map((item) => item.trim());
	}
	return null;
};

/***
 * Returns html encoded version of some of the conflicting markdown special characters
 * @param str {string} string to escape
 * @return string
 */
const escapeHTML = (str) =>
	str.replace(
		/[&<>')("]/g,
		(tag) =>
			({
				'&': '&amp;',
				'<': '&lt;',
				'>': '&gt;',
				"'": '&#39;',
				'"': '&quot;',
				')': '&rpar;',
				'(': '&lpar;',
			})[tag],
	);

/**
 * @typedef CategoryObj
 * @property {string} _
 */

/***
 * Converts categories from RSS Spec to parseable arrays
 * https://validator.w3.org/feed/docs/rss2.html#ltcategorygtSubelementOfLtitemgt
 * @param categories {[CategoryObj] | [string]}
 * @returns {[string]}
 */
const categoriesToArray = (categories) => {
	const categoriesStr = [];
	if (Array.isArray(categories)) {
		for (const item of categories) {
			// <category>C#</category>
			// <category>Controller</category>
			if (typeof item === 'string') {
				categoriesStr.push(item);
			}
			// <category domain="http://www.blogger.com/atom/ns#">C#</category>
			// <category domain="http://www.blogger.com/atom/ns#">Controller</category>
			else if (typeof item === 'object' && item._) {
				categoriesStr.push(item._);
			}
		}
	}
	return categoriesStr;
};

export {
	buildReadme,
	categoriesToArray,
	commitReadme,
	escapeHTML,
	exec,
	getParameterisedTemplate,
	truncateString,
	updateAndParseCompoundParams,
	warnAboutExistingEdits,
};
