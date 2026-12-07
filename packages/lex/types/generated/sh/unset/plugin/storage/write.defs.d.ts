import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.plugin.storage.write";
type $nsid = typeof $nsid;
export { $nsid };
export declare const $params: l.ParamsSchema<{}>;
export type $Params = l.InferOutput<typeof $params>;
export declare const $input: l.Payload<"application/json", l.ObjectSchema<{
    key: l.StringSchema<{
        readonly maxLength: 128;
    }>;
    value: l.LexMapSchema;
}>>;
export type $Input<B = l.BinaryData> = l.InferPayload<typeof $input, B>;
export type $InputBody<B = l.BinaryData> = l.InferPayloadBody<typeof $input, B>;
export declare const $output: l.Payload<undefined, undefined>;
export type $Output<B = l.BinaryData> = l.InferPayload<typeof $output, B>;
export type $OutputBody<B = l.BinaryData> = l.InferPayloadBody<typeof $output, B>;
declare const main: l.Procedure<"sh.unset.plugin.storage.write", l.ParamsSchema<{}>, l.Payload<"application/json", l.ObjectSchema<{
    key: l.StringSchema<{
        readonly maxLength: 128;
    }>;
    value: l.LexMapSchema;
}>>, l.Payload<undefined, undefined>, readonly ["TooLarge"]>;
export { main };
declare const $lxm = "sh.unset.plugin.storage.write";
type $lxm = typeof $lxm;
export { $lxm };
