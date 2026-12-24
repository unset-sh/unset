// The options form's field names: what plugin-settings-form.svelte draws and the page's `settings` action reads. A plugin
// chooses its settings' keys, so each has a prefix, and the form's own field a name that no key can be: in a form drawn
// before the prefix, a setting's bare key is never taken for it.

/** Names the installation the form was drawn for. */
export const INSTALLATION_FIELD = "form:installation";
export const settingField = (key: string): string => `setting:${key}`;
