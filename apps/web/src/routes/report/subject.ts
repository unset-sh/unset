// What the report form may name: an account's DID or one record's at:// URI, as the API takes them.
const DID = /^did:(?:plc:[a-z2-7]{24}|web:[a-z0-9.-]+)$/;
const RECORD =
  /^at:\/\/did:(?:plc:[a-z2-7]{24}|web:[a-z0-9.-]+)\/[a-zA-Z][a-zA-Z0-9-]*(?:\.[a-zA-Z0-9-]+)+\/[A-Za-z0-9._:~-]{1,512}$/;

export const isReportSubject = (value: unknown): value is string =>
  typeof value === "string" && (DID.test(value) || RECORD.test(value));
