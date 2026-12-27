// Each signed version has its own permanent URL and immutable receipt.
export const agreementVersion = 2;
export const hasCurrentAgreement = profile =>
  profile?.agreement?.version === agreementVersion && !!profile.agreement.acceptedAt;
