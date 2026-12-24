# How each format is stripped

`stripMetadata` copies the parts of a picture that draw it and drops the rest. Each walker reads its format with
bounds checks and throws `Malformed` on anything that does not parse, so a broken file is reported `unreadable`
rather than sent half-stripped. The only Exif field kept is Orientation, written back as a block of its own.

A file's own counts are never trusted for memory or time: a walker holds nothing for each part it passes, and every
part takes bytes in the file, so the largest upload is read in under a second with a few times its size in memory.

## JPEG

Layout (ITU-T T.81 Annex B): markers `0xFF xx`; every segment except SOI, EOI, RSTn and TEM is followed by a 2-byte
length that counts itself; after each SOS header comes entropy-coded data, in which `0xFF` is followed by `0x00` (a
stuffed byte) or RSTn.

- Kept: the tables, frame and scan headers (SOFn, DHT, DAC, DQT, DRI, DNL, SOS, DHP, EXP), restart markers, the ICC
  profile (APP2 `ICC_PROFILE`, so colours stay right) and Adobe's APP14 (it says how to read the colour channels).
- Dropped: every other APPn (Exif with its GPS position, camera and date; XMP; JFIF and its thumbnail; MPF and its
  secondary images; maker notes), comments, JPGn and reserved markers, and anything after EOI.
- Orientation goes back as an Exif APP1 of its own.

## PNG

Layout: the 8-byte signature, then chunks of a 4-byte length, a 4-byte type, the data and a CRC-32 over type and
data, ending with IEND.

- Kept, byte for byte with their CRCs: the critical chunks (IHDR, PLTE, IDAT, IEND) and the ones that set how
  pixels look (tRNS, gAMA, cHRM, sRGB, iCCP, sBIT, cICP, mDCV, cLLI, hRWL).
- Dropped: text (tEXt, zTXt, iTXt, where software writes authors, comments and XMP), eXIf, tIME, pHYs, every other
  ancillary or private chunk, and anything after IEND.
- An animated PNG (`acTL`) is refused as a moving picture. Orientation goes back as an eXIf chunk before IDAT.

## WebP

Layout (RFC 9649): `RIFF`, the file size after these 8 bytes (little-endian), `WEBP`, then chunks of a FourCC, a
little-endian size and the data, padded to an even length. A simple file (VP8 or VP8L alone) carries no metadata; an
extended one starts with VP8X, whose flags say whether ICCP, ALPH, EXIF, XMP or ANIM follow.

- Kept, in order: the chunks the specification names as necessary for reconstruction and colour correction of a
  still picture: VP8X, ICCP, ALPH, VP8, VP8L.
- Dropped: EXIF, XMP, unknown chunks, and anything past the RIFF size. `stripFoundWebp`, for a file another app put on a
  member's server and unset shows without converting it, drops ICCP as well. A picture in sRGB looks the same without it.
  One in a wider space (Display P3) is drawn a little duller: 4 of 255 on average for skin and landscape colours, and
  clearly so for a very strong red or green.
- An animated WebP (ANIM, ANMF or the VP8X animation flag) is refused. Orientation goes back as an EXIF chunk after
  the image data.

## AVIF

An ISO base media file. Its Exif and XMP are items of their own, found through the `meta` box, and other boxes can
carry text (`uuid` XMP, `xml `, `free`). Removing anything would mean rewriting the item tables and every offset
after it, so bytes are overwritten in place and every offset stays valid:

- An Exif item becomes an empty Exif block (no tags) padded with zeros. Every other `mime` item (XMP among them),
  every `uri ` item and every thumbnail (an `iref` `thmb` from it) becomes zeros.
- A box outside the allow-lists, at the top level, in `meta` or among the item properties in `ipco`, becomes a
  `free` box of zeros.
- No coded image data is touched, so AV1 metadata OBUs inside it stay; the image worker re-encodes without them.
- Refused as unreadable: an item of several extents that take no bytes in `iloc`, metadata extents that add up to more
  than the file (they lie over each other), and more than 1,000 metadata items and thumbnails.
- Orientation is not Exif's in AVIF: the `irot` and `imir` properties carry it, and they are kept. A sequence
  (`moov`) is refused as a moving picture.

Box layout (ISO/IEC 14496-12, as libheif 1.x reads it): a box is a 32-bit size (1: a 64-bit size follows the type; 0:
to the end of the file) and a type. `iinf` lists items (`infe`, version 2 or 3: id, protection, type, name, and for
`mime` a content type). `iloc` places each item's extents. `iref` holds one box per reference type, from an item to
items. The AVIF brands and the Exif item come from AV1 Image File Format v1.2.0.

## Exif

Orientation (TIFF tag 0x0112) says how to turn the stored pixels upright. It is read from TIFF-structured Exif (JPEG
APP1, PNG eXIf, WebP EXIF; an `Exif\0\0` prefix is skipped) and written back as a TIFF block holding that tag alone.
Layout (TIFF 6.0 section 2, Exif CIPA DC-008 4.6.2): a byte-order mark (`II` little-endian, `MM` big-endian), 42, the
offset of IFD0, then IFD0's 12-byte entries.
