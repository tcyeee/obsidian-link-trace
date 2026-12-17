/** Match only complete delimiter lines. A YAML value may itself contain "---". */
export function stripFrontmatter(raw: string): string {
	const text = raw.replace(/^\uFEFF/, "");
	if (!/^---[ \t]*[\r\n]/.test(text)) return text;
	const end = /[\r\n]---[ \t]*(?:\r\n?|\n|$)/.exec(text);
	return end ? text.slice(end.index + end[0].length) : text;
}

/** The editor can expose LF even when the vault stores CRLF. Preserve Markdown whitespace. */
export function hashNoteBody(raw: string, styleSnapshot?: string): string {
	const body = stripFrontmatter(raw).replace(/\r\n?/g, "\n");
	return hashBody(styleSnapshot ? body + "\0" + styleSnapshot : body);
}

/**
 * Fast, dependency-free djb2 hash of the note body. Used only to detect whether
 * the local body differs from the body that was last published — not for security.
 */
export function hashBody(body: string): string {
	let h = 5381;
	for (let i = 0; i < body.length; i++) {
		h = ((h << 5) + h + body.charCodeAt(i)) | 0;
	}
	return (h >>> 0).toString(36);
}
