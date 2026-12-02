# Draft space types

Lexicon documents with `"type": "space"` (atproto permissioned spaces, `@atproto/lex-document` 0.2.0): the space types
unset uses, their consent-screen titles and recommended collections. They sit here, outside `lexicons/`, because the
pinned generator (`@atproto/lex-builder` 0.1.23, `@atproto/lex-schema` 0.3.2) does not know the `space` definition yet
and refuses the whole build. Move them into `lexicons/sh/unset/space/` with the generator upgrade that supports it.
