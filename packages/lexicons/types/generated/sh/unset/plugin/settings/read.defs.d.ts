import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.plugin.settings.read";
type $nsid = typeof $nsid;
export { $nsid };
export declare const $params: l.ParamsSchema<{}>;
export type $Params = l.InferOutput<typeof $params>;
export declare const $output: l.Payload<"application/json", l.ObjectSchema<{
    values: l.LexMapSchema;
}>>;
export type $Output<B = l.BinaryData> = l.InferPayload<typeof $output, B>;
export type $OutputBody<B = l.BinaryData> = l.InferPayloadBody<typeof $output, B>;
declare const main: l.Query<"sh.unset.plugin.settings.read", l.ParamsSchema<{}>, l.Payload<"application/json", l.ObjectSchema<{
    values: l.LexMapSchema;
}>>, undefined>;
export { main };
declare const $lxm = "sh.unset.plugin.settings.read";
type $lxm = typeof $lxm;
export { $lxm };
