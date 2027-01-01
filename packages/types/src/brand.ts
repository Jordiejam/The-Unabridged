export const PRODUCT_IDENTITY = {
  /** Primary user-facing product name (ADDITIONAL_TERMS.md s.4). */
  name: "The Unabridged",
  /** Short name for compact surfaces such as PWA manifests. */
  shortName: "Unabridged",
  /** Concise product description. */
  description: "Personal library and reading space for ebooks, PDFs, audiobooks, and comics.",
  /** Immutable wire-protocol product identifier required by official BookOrbit mobile apps. */
  protocolProduct: "bookorbit",
  /** GitHub owner/repo slug for source links and release checks. */
  githubRepo: "Jordiejam/The-Unabridged",
  /** Complete Corresponding Source URL for this modified version (AGPLv3 s.13, ADDITIONAL_TERMS.md s.2). */
  sourceUrl: "https://github.com/Jordiejam/The-Unabridged",
  licenseUrl: "https://github.com/Jordiejam/The-Unabridged/blob/main/LICENSE",
  additionalTermsUrl: "https://github.com/Jordiejam/The-Unabridged/blob/main/ADDITIONAL_TERMS.md",
  /** Required upstream attribution metadata (ADDITIONAL_TERMS.md s.1). */
  upstream: {
    name: "BookOrbit",
    url: "https://github.com/bookorbit/bookorbit",
    copyright: "Copyright (C) 2025-2026 neon.",
    contributors: "Additional copyright is held by the respective BookOrbit contributors.",
  },
  /** Prominent modified-version notice and date (ADDITIONAL_TERMS.md s.3 & s.5). */
  modifiedNotice: "This is a modified version of BookOrbit and is not an official BookOrbit release.",
  modifiedDate: "2027-01-01",
} as const;

export type ProductIdentity = typeof PRODUCT_IDENTITY;
