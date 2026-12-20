/** Versioned, self-contained consumer contract; contains no Core database APIs. */
export type CoreIdentityReference = Readonly<{
  identityId: string;
  personId: string;
  displayName: string;
  memberId: string | null;
  memberStatus: string | null;
}>;
export type CoreIdentification = CoreIdentityReference & Readonly<{
  medium: "QR" | "NFC_OR_BARCODE";
  identificationOnly: true;
}>;
export type CoreIdentitiesPort = Readonly<{
  contractVersion: "bonni.identities/v1";
  identify(code: string): Promise<CoreIdentification>;
  get(identityId: string): Promise<CoreIdentityReference>;
}>;
