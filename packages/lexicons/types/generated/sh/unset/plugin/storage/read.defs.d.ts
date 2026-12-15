import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.plugin.storage.read";
type $nsid = typeof $nsid;
export { $nsid };
export declare const $params: l.ParamsSchema<{
    readonly key: l.StringSchema<{
        readonly maxLength: 128;
    }>;
}>;
export type $Params = l.InferOutput<typeof $params>;
export declare const $output: l.Payload<"application/json", l.ObjectSchema<{
    key: l.StringSchema<{
        readonly maxLength: 128;
    }>;
    value: l.OptionalSchema<l.LexMapSchema>;
}>>;
export type $Output<B = l.BinaryData> = l.InferPayload<typeof $output, B>;
export type $OutputBody<B = l.BinaryData> = l.InferPayloadBody<typeof $output, B>;
declare const main: l.Query<"sh.unset.plugin.storage.read", l.ParamsSchema<{
    readonly key: l.StringSchema<{
        readonly maxLength: 128;
    }>;
}>, l.Payload<"application/json", l.ObjectSchema<{
    key: l.StringSchema<{
        readonly maxLength: 128;
    }>;
    value: l.OptionalSchema<l.LexMapSchema>;
}>>, undefined>;
export { main };
declare const $lxm = "sh.unset.plugin.storage.read";
type $lxm = typeof $lxm;
export { $lxm };
