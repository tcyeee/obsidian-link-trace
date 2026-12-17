// Minimal stub for the `obsidian` runtime package so vitest (node env) can
// import modules that depend on it without a real Obsidian host.
export const MarkdownView = class {};
export const Notice = class {};
export const TFile = class {};
export const setIcon = () => {};
export const setTooltip = () => {};
export const normalizePath = (path: string) => path.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
export const arrayBufferToBase64 = (bytes: ArrayBuffer) => Buffer.from(bytes).toString("base64");
export const getFrontMatterInfo = (_raw: string) => ({ frontmatter: "" });
export const parseYaml = (_s: string) => ({});
export const Plugin = class {};
export const PluginSettingTab = class {};
export const ItemView = class {};
export const Modal = class {};
