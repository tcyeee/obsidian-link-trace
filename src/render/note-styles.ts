import { getFrontMatterInfo, parseYaml } from "obsidian";
import { hashNoteBody } from "../core/note-hash";
import { noteVariableCss } from "./page-css";
import selectorParser from "postcss-selector-parser";

export interface NoteStyles {
	classes: string[];
	css: string;
	theme: "theme-dark" | "theme-light" | "";
}

/** Read from the same source as the body, including unsaved editor changes. */
export function noteClasses(raw: string): string[] {
	const { frontmatter } = getFrontMatterInfo(raw);
	if (!frontmatter) return [];
	try {
		const fm = parseYaml(frontmatter) as Record<string, unknown> | null;
		const value = fm?.cssclasses ?? fm?.cssclass;
		const values = Array.isArray(value) ? value : [value];
		const names = new Set<string>();
		for (const item of values) {
			if (typeof item !== "string") continue;
			for (const name of item.split(/[\s,]+/)) {
				if (!name || /["'&<>]/.test(name) || Array.from(name).some(ch => ch.charCodeAt(0) < 32)) continue;
				names.add(name);
			}
		}
		return [...names];
	} catch {
		// Incomplete YAML while typing must not block the status bar or export.
		return [];
	}
}

// Keep only selector branches that positively reference a note class. In
// particular, ".report, body" and ":not(.report)" must not restyle the page.
function selectBranches(selector: selectorParser.Selector, classes: Set<string>): boolean {
	if (selector.nodes.some(node => node.type === "class" && classes.has(node.value))) return true;
	return selector.nodes.some(node => {
		if (node.type !== "pseudo" || ![":is", ":where"].includes(node.value)) return false;
		const matched = node.nodes.filter(branch => selectBranches(branch, classes));
		if (!matched.length) return false;
		node.nodes = matched;
		return true;
	});
}

function matchingSelector(selector: string, classes: Set<string>): string {
	try {
		return selectorParser().astSync(selector).nodes
			.filter(branch => selectBranches(branch, classes))
			.map(branch => branch.toString().trim()).join(", ");
	} catch {
		return ""; // Ignore unsupported selector syntax without losing the sheet.
	}
}

// Do not publish local asset paths or introduce remote requests from snippets.
const resource = /\b(?:url|(?:-webkit-)?image-set|image|src)\s*\(/i;
function declarations(style: CSSStyleDeclaration): string {
	if (!resource.test(style.cssText)) return style.cssText;
	return Array.from(style).map(name => {
		const value = style.getPropertyValue(name);
		if (resource.test(value)) return "";
		return `${name}: ${value}${style.getPropertyPriority(name) ? " !important" : ""};`;
	}).join(" ");
}

export function collectNoteStyles(names: string[], doc: Document): NoteStyles {
	// Popout documents have their own CSS rule constructors.
	const win = doc.defaultView ?? window;
	const classes = new Set(names);
	const needles = names.map(name => "." + CSS.escape(name));

	function collect(rules: CSSRuleList, scoped = false): string {
		let css = "";
		for (const rule of Array.from(rules)) {
			if (rule instanceof win.CSSStyleRule) {
				const { selectorText, cssRules } = rule;
				// Avoid parsing thousands of unrelated selectors on every edit.
				const selector = scoped ? selectorText :
					needles.some(token => selectorText.includes(token)) ? matchingSelector(selectorText, classes) : "";
				const nested = cssRules?.length ? collect(cssRules, !!selector) : "";
				const body = (selector ? declarations(rule.style) : "") + nested;
				if (body) css += `${selector || selectorText} { ${body} }\n`;
			} else if (scoped && win.CSSNestedDeclarations && rule instanceof win.CSSNestedDeclarations) {
				// Nested declarations after an @media block in newer Chromium.
				css += declarations(rule.style);
			} else if ("cssRules" in rule && !(rule instanceof win.CSSKeyframesRule)) {
				// Keep conditional rules conditional, including native CSS nesting.
				const body = collect((rule as CSSGroupingRule).cssRules, scoped);
				if (body) css += `${rule.cssText.split("{", 1)[0]}{\n${body}}\n`;
			}
		}
		return css;
	}

	let css = "";
	for (const sheet of [...Array.from(doc.styleSheets), ...(doc.adoptedStyleSheets ?? [])]) {
		if (sheet.disabled) continue;
		let rules: CSSRuleList;
		try {
			rules = sheet.cssRules;
		} catch {
			continue; // Cross-origin sheets may not expose their rules.
		}
		const body = collect(rules);
		if (!body) continue;
		const media = sheet.media?.mediaText;
		css += media && media !== "all" ? `@media ${media} {\n${body}}\n` : body;
	}

	// Snapshot only referenced inherited variables. Class-local overrides still
	// win and CSS var() fallbacks remain intact when a variable is undefined.
	const bindings = noteVariableCss(css);
	const vars = new Set<string>();
	let computed: CSSStyleDeclaration | undefined;
	for (const match of css.matchAll(/\bvar\(\s*(--[\w-]+)/g)) {
		computed ??= doc.defaultView?.getComputedStyle(doc.body);
		const value = computed?.getPropertyValue(match[1]).trim();
		if (value && !resource.test(value)) vars.add(`${match[1]}: ${value};`);
	}
	css = bindings + css;
	if (vars.size) css = `:root { ${[...vars].join(" ")} }\n` + css;
	const theme = /\.theme-(?:dark|light)\b/.test(css)
		? (doc.body.classList.contains("theme-dark") ? "theme-dark" : "theme-light") : "";
	return { classes: names, css, theme };
}

export function readNoteStyles(raw: string): NoteStyles | undefined {
	const names = noteClasses(raw);
	if (names.length) return collectNoteStyles(names, activeDocument);
}

/** Keep existing share_hash values valid on notes without cssclasses. */
export function noteHash(raw: string, styles: NoteStyles | undefined): string {
	return hashNoteBody(raw, styles && JSON.stringify(styles));
}
