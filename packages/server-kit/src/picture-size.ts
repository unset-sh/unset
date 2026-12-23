/**
 * The largest picture unset makes and keeps, in bytes: `image.maxSize` of sh.unset.embed.image and `avatar.maxSize` of
 * sh.unset.actor.profile. The image worker writes none larger and the API reads any up to it, so what was stored can
 * always be read back.
 */
export const LARGEST_PICTURE_BYTES = 1_500_000;
