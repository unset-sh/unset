import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.plugin.notify";
type $nsid = typeof $nsid;
export { $nsid };
export declare const $params: l.ParamsSchema<{}>;
export type $Params = l.InferOutput<typeof $params>;
export declare const $input: l.Payload<"application/json", l.ObjectSchema<{
    text: l.StringSchema<{
        readonly maxLength: 1400;
        readonly maxGraphemes: 140;
    }>;
    topic: l.OptionalSchema<l.StringSchema<{
        readonly maxLength: 200;
        readonly maxGraphemes: 20;
    }>>;
    href: l.OptionalSchema<l.StringSchema<{
        readonly maxLength: 200;
    }>>;
    dedupeKey: l.OptionalSchema<l.StringSchema<{
        readonly maxLength: 64;
    }>>;
}>>;
export type $Input<B = l.BinaryData> = l.InferPayload<typeof $input, B>;
export type $InputBody<B = l.BinaryData> = l.InferPayloadBody<typeof $input, B>;
export declare const $output: l.Payload<undefined, undefined>;
export type $Output<B = l.BinaryData> = l.InferPayload<typeof $output, B>;
export type $OutputBody<B = l.BinaryData> = l.InferPayloadBody<typeof $output, B>;
declare const main: l.Procedure<"sh.unset.plugin.notify", l.ParamsSchema<{}>, l.Payload<"application/json", l.ObjectSchema<{
    text: l.StringSchema<{
        readonly maxLength: 1400;
        readonly maxGraphemes: 140;
    }>;
    topic: l.OptionalSchema<l.StringSchema<{
        readonly maxLength: 200;
        readonly maxGraphemes: 20;
    }>>;
    href: l.OptionalSchema<l.StringSchema<{
        readonly maxLength: 200;
    }>>;
    dedupeKey: l.OptionalSchema<l.StringSchema<{
        readonly maxLength: 64;
    }>>;
}>>, l.Payload<undefined, undefined>, readonly ["RateLimited"]>;
export { main };
declare const $lxm = "sh.unset.plugin.notify";
type $lxm = typeof $lxm;
export { $lxm };
