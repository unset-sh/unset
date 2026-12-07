import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.plugin.profile.read";
type $nsid = typeof $nsid;
export { $nsid };
export declare const $params: l.ParamsSchema<{
    readonly did: l.OptionalSchema<l.StringSchema<{
        readonly format: "did";
    }>>;
}>;
export type $Params = l.InferOutput<typeof $params>;
export declare const $output: l.Payload<"application/json", l.ObjectSchema<{
    did: l.StringSchema<{
        readonly format: "did";
    }>;
    displayName: l.OptionalSchema<l.StringSchema<{
        readonly maxLength: 640;
        readonly maxGraphemes: 64;
    }>>;
    handle: l.OptionalSchema<l.StringSchema<{
        readonly format: "handle";
    }>>;
}>>;
export type $Output<B = l.BinaryData> = l.InferPayload<typeof $output, B>;
export type $OutputBody<B = l.BinaryData> = l.InferPayloadBody<typeof $output, B>;
declare const main: l.Query<"sh.unset.plugin.profile.read", l.ParamsSchema<{
    readonly did: l.OptionalSchema<l.StringSchema<{
        readonly format: "did";
    }>>;
}>, l.Payload<"application/json", l.ObjectSchema<{
    did: l.StringSchema<{
        readonly format: "did";
    }>;
    displayName: l.OptionalSchema<l.StringSchema<{
        readonly maxLength: 640;
        readonly maxGraphemes: 64;
    }>>;
    handle: l.OptionalSchema<l.StringSchema<{
        readonly format: "handle";
    }>>;
}>>, readonly ["NotFound"]>;
export { main };
declare const $lxm = "sh.unset.plugin.profile.read";
type $lxm = typeof $lxm;
export { $lxm };
