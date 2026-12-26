import { type App, ButtonComponent, Modal } from "obsidian";
import { t } from "../core/i18n";

/** A legacy custom URL alone can't tell us which bucket it served. */
export function confirmLegacyDeletion(app: App, url: string, target: string): Promise<boolean> {
	return new Promise(resolve => {
		const modal = new Modal(app);
		modal.setTitle(t("modal.unpublish.title"));
		modal.contentEl.createEl("p", { text: t("orphan.confirmStorage") });
		modal.contentEl.createEl("p", { text: url });
		modal.contentEl.createEl("p", { text: t("orphan.deleteTarget") });
		modal.contentEl.createEl("code", { text: target });
		const buttons = modal.contentEl.createDiv({ cls: "modal-button-container" });
		let confirmed = false;
		new ButtonComponent(buttons).setButtonText(t("modal.btn.cancel")).onClick(() => modal.close());
		new ButtonComponent(buttons).setButtonText(t("modal.btn.confirmUnpublish")).setDestructive().onClick(() => {
			confirmed = true;
			modal.close();
		});
		modal.onClose = () => resolve(confirmed);
		modal.open();
	});
}
