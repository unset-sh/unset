import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.plugin.bookmark.add";
type $nsid = typeof $nsid;
export { $nsid };
export declare const $params: l.ParamsSchema<{}>;
export type $Params = l.InferOutput<typeof $params>;
export declare const $input: l.Payload<"application/json", l.ObjectSchema<{
    subject: l.OptionalSchema<l.StringSchema<{
        readonly format: "at-uri";
        readonly maxLength: 2048;
    }>>;
    href: l.OptionalSchema<l.StringSchema<{
        readonly maxLength: 200;
    }>>;
}>>;
export type $Input<B = l.BinaryData> = l.InferPayload<typeof $input, B>;
export type $InputBody<B = l.BinaryData> = l.InferPayloadBody<typeof $input, B>;
export declare const $output: l.Payload<"application/json", l.ObjectSchema<{
    key: l.StringSchema<{
        readonly maxLength: 32;
    }>;
}>>;
export type $Output<B = l.BinaryData> = l.InferPayload<typeof $output, B>;
export type $OutputBody<B = l.BinaryData> = l.InferPayloadBody<typeof $output, B>;
declare const main: l.Procedure<"sh.unset.plugin.bookmark.add", l.ParamsSchema<{}>, l.Payload<"application/json", l.ObjectSchema<{
    subject: l.OptionalSchema<l.StringSchema<{
        readonly format: "at-uri";
        readonly maxLength: 2048;
    }>>;
    href: l.OptionalSchema<l.StringSchema<{
        readonly maxLength: 200;
    }>>;
}>>, l.Payload<"application/json", l.ObjectSchema<{
    key: l.StringSchema<{
        readonly maxLength: 32;
    }>;
}>>, readonly ["BookmarksFull", "RateLimited"]>;
export { main };
declare const $lxm = "sh.unset.plugin.bookmark.add";
type $lxm = typeof $lxm;
export { $lxm };
