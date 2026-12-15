import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.plugin.bookmark.list";
type $nsid = typeof $nsid;
export { $nsid };
export declare const $params: l.ParamsSchema<{
    readonly limit: l.OptionalSchema<l.WithDefaultSchema<l.IntegerSchema>>;
    readonly cursor: l.OptionalSchema<l.StringSchema<{
        readonly maxLength: 8;
    }>>;
}>;
export type $Params = l.InferOutput<typeof $params>;
export declare const $output: l.Payload<"application/json", l.ObjectSchema<{
    bookmarks: l.ArraySchema<l.RefSchema<l.Validator<View, View>>>;
    cursor: l.OptionalSchema<l.StringSchema<{
        readonly maxLength: 8;
    }>>;
}>>;
export type $Output<B = l.BinaryData> = l.InferPayload<typeof $output, B>;
export type $OutputBody<B = l.BinaryData> = l.InferPayloadBody<typeof $output, B>;
declare const main: l.Query<"sh.unset.plugin.bookmark.list", l.ParamsSchema<{
    readonly limit: l.OptionalSchema<l.WithDefaultSchema<l.IntegerSchema>>;
    readonly cursor: l.OptionalSchema<l.StringSchema<{
        readonly maxLength: 8;
    }>>;
}>, l.Payload<"application/json", l.ObjectSchema<{
    bookmarks: l.ArraySchema<l.RefSchema<l.Validator<View, View>>>;
    cursor: l.OptionalSchema<l.StringSchema<{
        readonly maxLength: 8;
    }>>;
}>>, undefined>;
export { main };
declare const $lxm = "sh.unset.plugin.bookmark.list";
type $lxm = typeof $lxm;
export { $lxm };
/** One bookmark: exactly one of `subject` or `href`. */
type View = {
    $type?: 'sh.unset.plugin.bookmark.list#view';
    key: string;
    subject?: l.AtUriString;
    href?: string;
    createdAt: l.DatetimeString;
};
export type { View };
/** One bookmark: exactly one of `subject` or `href`. */
declare const view: l.TypedObjectSchema<"sh.unset.plugin.bookmark.list#view", l.Validator<View, View>>;
export { view };
