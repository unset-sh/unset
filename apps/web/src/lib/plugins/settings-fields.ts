// The options form's field names: what plugin-settings-form.svelte draws and the page's `settings` action reads. A plugin
// chooses its settings' keys, so each has a prefix that no field of the form's own has.

/** Names the installation the form was drawn for. */
export const INSTALLATION_FIELD = "installation";
export const settingField = (key: string): string => `setting:${key}`;
